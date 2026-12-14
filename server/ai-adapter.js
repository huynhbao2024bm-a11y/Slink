'use strict';

const { ApiError } = require('./auth');
const { DEFAULT_CONFIG_ENTRIES } = require('./platform-config');
const { assertSafeOutboundUrl, publicRecords } = require('./providers/safe-url');

const DEFAULT_TIMEOUT_MS = 15000;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

function vnDayKey(nowMs = Date.now()) {
  return new Date(nowMs + VN_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Resolve effective SIK adapter config from platform_config['ai-sik'] + env overrides.
 */
function resolveSikConfig(platformConfig = {}, env = {}) {
  const base = DEFAULT_CONFIG_ENTRIES['ai-sik'];
  const stored = platformConfig?.['ai-sik']?.value || {};
  const merged = { ...base, ...stored };
  if (typeof env.SIK_AI_PROVIDER === 'string' && ['gemini', 'openai_compatible'].includes(env.SIK_AI_PROVIDER.trim())) {
    merged.provider = env.SIK_AI_PROVIDER.trim();
  }
  if (typeof env.SIK_AI_MODEL === 'string' && env.SIK_AI_MODEL.trim()) {
    merged.model = env.SIK_AI_MODEL.trim();
  }
  if (typeof env.SIK_OPENAI_BASE_URL === 'string' && env.SIK_OPENAI_BASE_URL.trim()) {
    merged.openaiBaseUrl = env.SIK_OPENAI_BASE_URL.trim();
  }
  if (typeof env.SIK_OPENAI_MODEL === 'string' && env.SIK_OPENAI_MODEL.trim()) {
    merged.openaiModel = env.SIK_OPENAI_MODEL.trim();
  }
  return merged;
}

/**
 * In-memory daily circuit breaker with 7-day spike detection and 1-time alert firing per trip.
 */
function createAiCircuitBreaker({ nowFn = () => Date.now(), onTrip = null } = {}) {
  const dailyCounts = new Map();
  let manualOpen = false;
  let manualReason = '';
  let trippedDay = '';

  function pruneOldDays(todayKey) {
    for (const key of dailyCounts.keys()) {
      if (key < todayKey && dailyCounts.size > 14) {
        dailyCounts.delete(key);
      }
    }
  }

  function baselineAverage(todayKey) {
    const prior = Array.from(dailyCounts.entries())
      .filter(([day, count]) => day < todayKey && count > 0)
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([, count]) => count)
      .slice(-7);
    if (!prior.length) return 0;
    return Math.round(prior.reduce((sum, n) => sum + n, 0) / prior.length);
  }

  return {
    increment() {
      const today = vnDayKey(nowFn());
      pruneOldDays(today);
      const next = (dailyCounts.get(today) || 0) + 1;
      dailyCounts.set(today, next);
      return next;
    },
    setManualOpen(open, reason = 'Mở cầu dao thủ công') {
      manualOpen = Boolean(open);
      manualReason = manualOpen ? String(reason || 'Mở cầu dao thủ công') : '';
    },
    seedDayCount(dayKey, count) {
      if (typeof dayKey === 'string' && Number.isFinite(count) && count >= 0) {
        dailyCounts.set(dayKey, Math.trunc(count));
      }
    },
    status(aiConfig = {}, { externalBaseline = 0 } = {}) {
      const today = vnDayKey(nowFn());
      const todayCalls = dailyCounts.get(today) || 0;
      const limit = Number.isInteger(aiConfig.circuitBreakerDailyLimit) ? aiConfig.circuitBreakerDailyLimit : 1500;
      const spikeFactor = Number.isInteger(aiConfig.circuitBreakerSpikeFactor) ? aiConfig.circuitBreakerSpikeFactor : 3;
      const minBaseline = Number.isInteger(aiConfig.circuitBreakerMinBaseline) ? aiConfig.circuitBreakerMinBaseline : 20;
      const baseline = Math.max(externalBaseline || 0, baselineAverage(today));
      const spikeLimit = baseline >= minBaseline ? baseline * spikeFactor : limit;

      let reason = '';
      let autoTripped = false;
      if (aiConfig.enabled === false) reason = 'Trợ lý SIK đang tắt trong cấu hình hệ thống.';
      else if (aiConfig.circuitBreakerManualOpen || manualOpen) reason = manualReason || 'Cầu dao AI đang bật thủ công.';
      else if (todayCalls >= limit) {
        reason = `Vượt hạn mức ngày (${todayCalls}/${limit} lượt).`;
        autoTripped = true;
      } else if (todayCalls >= spikeLimit) {
        reason = `Tăng đột biến (${todayCalls} lượt vs ngưỡng ${spikeLimit}).`;
        autoTripped = true;
      }

      return {
        open: Boolean(reason),
        autoTripped,
        reason,
        today,
        todayCalls,
        dailyLimit: limit,
        baseline,
        spikeLimit,
      };
    },
    checkAndTrip(aiConfig = {}, context = {}) {
      const current = this.status(aiConfig, context);
      if (!current.open) return current;
      if (current.autoTripped && trippedDay !== current.today) {
        trippedDay = current.today;
        if (typeof onTrip === 'function') {
          Promise.resolve(onTrip({ ...current, ...context })).catch(() => {});
        }
      }
      return current;
    },
  };
}

function toGeminiToolDeclarations(tools) {
  return [{
    functionDeclarations: tools.map((tool) => {
      const decl = {
        name: tool.name,
        description: tool.description,
      };
      if (tool.parameters && !(tool.parameters.type === 'object' && Object.keys(tool.parameters.properties || {}).length === 0)) {
        decl.parameters = tool.parameters;
      }
      return decl;
    }),
  }];
}

function toOpenAiTools(tools) {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

function buildGeminiContents(systemPrompt, messages) {
  const contents = [];
  for (const msg of messages) {
    if (msg.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: String(msg.content || '') }] });
    } else if (msg.role === 'assistant') {
      const parts = [];
      if (msg.content) parts.push({ text: String(msg.content) });
      if (Array.isArray(msg.toolCalls)) {
        for (const call of msg.toolCalls) {
          const fcPart = { functionCall: { name: call.name, args: call.args || {} } };
          if (call.thoughtSignature) fcPart.thoughtSignature = call.thoughtSignature;
          parts.push(fcPart);
        }
      }
      contents.push({ role: 'model', parts: parts.length ? parts : [{ text: '' }] });
    } else if (msg.role === 'tool') {
      const fnPart = {
        functionResponse: {
          name: msg.name,
          response: { result: msg.result },
        },
      };
      const prev = contents[contents.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.parts) && prev.parts.every((p) => p.functionResponse)) {
        prev.parts.push(fnPart);
      } else {
        contents.push({ role: 'user', parts: [fnPart] });
      }
    }
  }
  return {
    systemInstruction: systemPrompt ? { parts: [{ text: systemPrompt }] } : undefined,
    contents,
  };
}

function buildOpenAiMessages(systemPrompt, messages) {
  const out = [];
  if (systemPrompt) out.push({ role: 'system', content: systemPrompt });
  for (const msg of messages) {
    if (msg.role === 'user') {
      out.push({ role: 'user', content: String(msg.content || '') });
    } else if (msg.role === 'assistant') {
      const entry = { role: 'assistant', content: msg.content || null };
      if (Array.isArray(msg.toolCalls) && msg.toolCalls.length) {
        entry.tool_calls = msg.toolCalls.map((call, idx) => ({
          id: call.id || `call_${idx}`,
          type: 'function',
          function: {
            name: call.name,
            arguments: JSON.stringify(call.args || {}),
          },
        }));
      }
      out.push(entry);
    } else if (msg.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: msg.toolCallId || 'call_0',
        name: msg.name,
        content: JSON.stringify(msg.result ?? {}),
      });
    }
  }
  return out;
}

async function callGeminiProvider({ apiKey, model, systemPrompt, messages, tools, temperature, maxTokens, fetchImpl, timeoutMs }) {
  if (!apiKey) {
    throw new ApiError(503, 'ai_unavailable', 'Chưa cấu hình GEMINI_API_KEY cho trợ lý SIK.');
  }
  const { systemInstruction, contents } = buildGeminiContents(systemPrompt, messages);
  const body = {
    ...(systemInstruction ? { systemInstruction } : {}),
    contents,
    generationConfig: {
      temperature: typeof temperature === 'number' ? temperature : 0.2,
      maxOutputTokens: maxTokens || 1536,
    },
    ...(tools?.length ? { tools: toGeminiToolDeclarations(tools) } : {}),
  };
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new ApiError(504, 'ai_timeout', 'Trợ lý AI phản hồi chậm. Vui lòng thử lại.');
    }
    throw new ApiError(502, 'ai_bad_response', 'Không kết nối được máy chủ AI.');
  }
  if (response.status === 429) {
    throw new ApiError(429, 'ai_quota', 'Hạn mức API AI tạm thời đạt giới hạn.');
  }
  if (!response.ok) {
    const err = new ApiError(502, 'ai_bad_response', `Máy chủ AI lỗi HTTP ${response.status}.`);
    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
      err.nonTransient = true;
    }
    throw err;
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError(502, 'ai_bad_response', 'AI trả về dữ liệu không hợp lệ.');
  }
  const parts = payload?.candidates?.[0]?.content?.parts || [];
  const textParts = [];
  const toolCalls = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (typeof part?.text === 'string' && part.text) textParts.push(part.text);
    if (part?.functionCall?.name) {
      toolCalls.push({
        id: `gemini_${Date.now()}_${i}`,
        name: String(part.functionCall.name),
        args: part.functionCall.args && typeof part.functionCall.args === 'object' ? part.functionCall.args : {},
        ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
      });
    }
  }
  return {
    text: textParts.join('\n').trim(),
    toolCalls,
    usage: payload?.usageMetadata || null,
    modelUsed: model,
    providerUsed: 'gemini',
  };
}

async function callOpenAiProvider({ baseUrl, apiKey, model, systemPrompt, messages, tools, temperature, maxTokens, fetchImpl, timeoutMs, verifyDns = false }) {
  if (!baseUrl || !apiKey || !model) {
    const err = new ApiError(503, 'ai_unavailable', 'Chưa cấu hình đầy đủ OpenAI-compatible adapter.');
    err.nonTransient = true;
    throw err;
  }
  const rawBase = String(baseUrl).trim();
  if (rawBase.startsWith('/')) {
    const err = new ApiError(400, 'invalid_ai_endpoint', 'Địa chỉ OpenAI-compatible không hợp lệ.');
    err.nonTransient = true;
    throw err;
  }
  let parsedBase;
  try {
    parsedBase = assertSafeOutboundUrl(rawBase, { allowLocalInTest: false, label: 'openaiBaseUrl' });
    if (verifyDns) await publicRecords(parsedBase.hostname);
  } catch (validationErr) {
    const err = new ApiError(400, 'invalid_ai_endpoint', validationErr?.message || 'Địa chỉ AI không hợp lệ.');
    err.nonTransient = true;
    throw err;
  }
  const normalizedBase = `${parsedBase.origin}${parsedBase.pathname}`.replace(/\/+$/, '');
  const endpoint = `${normalizedBase}/chat/completions`;
  const body = {
    model,
    messages: buildOpenAiMessages(systemPrompt, messages),
    temperature: typeof temperature === 'number' ? temperature : 0.2,
    max_tokens: maxTokens || 1536,
    ...(tools?.length ? { tools: toOpenAiTools(tools), tool_choice: 'auto' } : {}),
  };
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new ApiError(504, 'ai_timeout', 'Trợ lý AI phản hồi chậm. Vui lòng thử lại.');
    }
    throw new ApiError(502, 'ai_bad_response', 'Không kết nối được nhà cung cấp AI dự phòng.');
  }
  if (response.status === 429) {
    throw new ApiError(429, 'ai_quota', 'Nhà cung cấp AI tạm thời đạt giới hạn.');
  }
  if (!response.ok) {
    const err = new ApiError(502, 'ai_bad_response', `Nhà cung cấp AI lỗi HTTP ${response.status}.`);
    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
      err.nonTransient = true;
    }
    throw err;
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError(502, 'ai_bad_response', 'AI trả về JSON không hợp lệ.');
  }
  const message = payload?.choices?.[0]?.message || {};
  const toolCalls = [];
  if (Array.isArray(message.tool_calls)) {
    for (let i = 0; i < message.tool_calls.length; i += 1) {
      const tc = message.tool_calls[i];
      if (!tc?.function?.name) continue;
      let parsedArgs = {};
      if (typeof tc.function.arguments === 'string' && tc.function.arguments.trim()) {
        try {
          parsedArgs = JSON.parse(tc.function.arguments);
        } catch {
          parsedArgs = {};
        }
      } else if (tc.function.arguments && typeof tc.function.arguments === 'object') {
        parsedArgs = tc.function.arguments;
      }
      toolCalls.push({
        id: tc.id || `openai_${Date.now()}_${i}`,
        name: String(tc.function.name),
        args: parsedArgs,
      });
    }
  }
  return {
    text: typeof message.content === 'string' ? message.content.trim() : '',
    toolCalls,
    usage: payload?.usage ? {
      promptTokenCount: payload.usage.prompt_tokens || 0,
      candidatesTokenCount: payload.usage.completion_tokens || 0,
    } : null,
    modelUsed: payload?.model || model,
    providerUsed: 'openai_compatible',
  };
}

/**
 * Hot-swappable model turn runner: invokes active provider from Config-as-Data and falls back cleanly on transient error.
 */
async function invokeSikModelTurn({
  aiConfig,
  env = {},
  aiClient = null,
  fetchImpl = globalThis.fetch,
  systemPrompt,
  messages,
  tools = [],
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (aiClient && typeof aiClient.generateChatTurn === 'function') {
    return aiClient.generateChatTurn({ aiConfig, systemPrompt, messages, tools });
  }

  const provider = aiConfig?.provider === 'openai_compatible' ? 'openai_compatible' : 'gemini';
  const primaryModel = provider === 'openai_compatible'
    ? (aiConfig.openaiModel || aiConfig.model || 'gpt-4o-mini')
    : (aiConfig.model || env.GEMINI_MODEL || 'gemini-3-flash-preview');
  const geminiKey = String(env.GEMINI_API_KEY || '').trim();
  const openaiKey = String(env.SIK_OPENAI_API_KEY || env.OPENAI_API_KEY || '').trim();

  const verifyDns = fetchImpl === globalThis.fetch || (Boolean(env?.NODE_ENV) && env.NODE_ENV !== 'test');
  const runAttempt = (targetProvider, targetModel) => {
    if (targetProvider === 'openai_compatible') {
      return callOpenAiProvider({
        baseUrl: aiConfig.openaiBaseUrl || env.SIK_OPENAI_BASE_URL || '',
        apiKey: openaiKey,
        model: targetModel,
        systemPrompt,
        messages,
        tools,
        temperature: aiConfig.temperature,
        maxTokens: aiConfig.maxTokens,
        fetchImpl,
        timeoutMs,
        verifyDns,
      });
    }
    return callGeminiProvider({
      apiKey: geminiKey,
      model: targetModel,
      systemPrompt,
      messages,
      tools,
      temperature: aiConfig.temperature,
      maxTokens: aiConfig.maxTokens,
      fetchImpl,
      timeoutMs,
    });
  };

  try {
    return await runAttempt(provider, primaryModel);
  } catch (primaryError) {
    if (primaryError?.nonTransient) throw primaryError;
    const fallbackModel = String(aiConfig?.fallbackModel || '').trim();
    if (provider === 'gemini' && fallbackModel && fallbackModel !== primaryModel && geminiKey) {
      return await runAttempt('gemini', fallbackModel);
    }
    if (provider === 'openai_compatible' && geminiKey) {
      const geminiFallback = fallbackModel || aiConfig?.model || env.GEMINI_MODEL || 'gemini-2.5-flash';
      return await runAttempt('gemini', geminiFallback);
    }
    throw primaryError;
  }
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  createAiCircuitBreaker,
  invokeSikModelTurn,
  resolveSikConfig,
  vnDayKey,
};
