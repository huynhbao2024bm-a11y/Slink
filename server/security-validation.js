'use strict';

const { z } = require('zod');

const uuidString = z.string().uuid();
const nonEmptyText = (max) => z.string().min(1).max(max);

const adminLoginSchema = z.object({
  email: z.string().trim().min(3).max(254),
  password: z.string().min(1).max(128),
}).strict();

const adminTotpCodeSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
}).strict();

const adminWriteBodySchema = z.object({
  requestId: uuidString,
  reason: z.string().trim().min(3).max(500),
  confirmation: z.string().max(40).optional(),
  expectedStatus: z.string().max(40).optional(),
  status: z.string().max(40).optional(),
  duration: z.number().int().min(1).max(10000).optional(),
  reference: z.string().max(120).optional(),
  amountVnd: z.string().max(32).optional(),
  role: z.enum(['ops', 'super', 'revoked']).optional(),
  key: z.string().max(64).optional(),
  revision: z.number().int().min(0).max(2147483646).optional(),
  value: z.any().optional(),
  referrerId: uuidString.optional(),
  orderCode: z.number().int().optional(),
  revokeEntitlement: z.boolean().optional(),
  reply: z.string().max(1000).optional(),
  evidenceRef: z.string().max(120).optional(),
  reEnableFlags: z.boolean().optional(),
}).strict();

const shopLoginSchema = z.object({
  email: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(128),
}).strict();

const passwordResetRequestSchema = z.object({
  email: z.string().trim().min(1).max(254),
  captchaToken: z.string().max(1000).optional(),
  captchaAnswer: z.string().max(64).optional(),
}).strict();

const passwordResetCompleteSchema = z.object({
  token: nonEmptyText(128),
  password: z.string().min(12).max(128),
}).strict();

const subscriptionCheckoutSchema = z.object({
  requestId: uuidString,
  months: z.number().int().min(1).max(60),
  expectedAmount: z.number().int().min(1).max(1_000_000_000),
  tier: z.enum(['pro', 'business']).optional(),
  planCode: z.string().regex(/^[a-z0-9_-]{2,40}$/i).optional(),
}).strict();

const subscriptionCancelSchema = z.object({
  orderCode: z.number().int().min(1_000_000_000_000),
}).strict();

const aiParseOrderSchema = z.object({
  transcript: z.string().min(1).max(2000),
}).strict();

const aiParseInvoiceSchema = z.object({
  mimeType: z.string().trim().min(1).max(60),
  imageBase64: z.string().min(1).max(6_000_000),
  draftVersion: z.number().int().min(1).max(2).optional(),
}).strict();

const aiParseChannelOrderSchema = z.object({
  text: z.string().max(2000).optional(),
  mimeType: z.string().trim().max(60).optional(),
  imageBase64: z.string().max(6_000_000).optional(),
}).strict();

function parseStrict(schema, input, message = 'Dữ liệu gửi lên không hợp lệ hoặc chứa trường không được phép.') {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    const error = new Error(message);
    error.name = 'ApiError';
    error.statusCode = 400;
    error.code = 'validation_error';
    throw error;
  }
  return result.data;
}

module.exports = {
  parseStrict,
  adminLoginSchema,
  adminTotpCodeSchema,
  adminWriteBodySchema,
  shopLoginSchema,
  passwordResetRequestSchema,
  passwordResetCompleteSchema,
  subscriptionCheckoutSchema,
  subscriptionCancelSchema,
  aiParseOrderSchema,
  aiParseInvoiceSchema,
  aiParseChannelOrderSchema,
};
