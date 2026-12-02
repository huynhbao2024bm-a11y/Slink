'use strict';

const path = require('node:path');
const { authenticate, requireCsrf, ApiError } = require('./auth');
const { UUID_PATTERN, withUser } = require('./db');

const PAGE = '/yeu-cau-du-lieu';
const API = '/api/privacy/requests';

function registerPrivacyRoutes(app, { pool, env }) {
  async function subject(request, op, payload = {}) {
    const auth = await authenticate(pool,request);
    if (request.method !== 'GET') requireCsrf(request,env);
    try {
      return await withUser(pool,auth.userId,async client => {
        const response = await client.query('SELECT public.platform_privacy_subject($1,$2::jsonb) AS value',[op,JSON.stringify(payload)]);
        return response.rows[0].value;
      });
    } catch (error) {
      if (error.code === '42501') throw new ApiError(403,'privacy_permission','Cần xác minh email, hoặc dùng đúng tài khoản chủ cửa hàng.');
      if (error.code === '23505') throw new ApiError(409,'privacy_request_open','Bạn đã có yêu cầu cùng loại đang xử lý.');
      if (error.code === '40001') throw new ApiError(409,'privacy_request_changed','Yêu cầu đã đổi. Tải lại để xem trạng thái mới.');
      if (error.code === 'P0002') throw new ApiError(404,'privacy_not_found','Không tìm thấy yêu cầu.');
      if (error.code === '22023') throw new ApiError(400,'privacy_invalid_request','Kiểm tra thông tin yêu cầu.');
      throw error;
    }
  }
  const staticFolder = path.join(__dirname,'..','admin');
  app.get(PAGE,async (request,reply) => {
    await authenticate(pool,request);
    return reply.header('Cache-Control','no-store').header('X-Robots-Tag','noindex, nofollow').sendFile('privacy-requests.html',staticFolder);
  });
  app.get(PAGE + '/page.js',(_request,reply) => reply.sendFile('privacy-requests.js',staticFolder));
  app.get(PAGE + '/page.css',(_request,reply) => reply.sendFile('admin.css',staticFolder));
  app.get(API,async request => ({items:await subject(request,'list')}));
  app.get(API + '/:id/profile.json',async (request,reply) => {
    if (!UUID_PATTERN.test(request.params.id)) throw new ApiError(400,'privacy_invalid_request','Mã yêu cầu không hợp lệ.');
    const data = await subject(request,'profile-export',{requestId:request.params.id});
    return reply.header('Cache-Control','no-store').header('Content-Disposition','attachment; filename="slink-ho-so-tai-khoan.json"')
      .type('application/json; charset=utf-8').send(data);
  });
  const rateLimit = { config:{rateLimit:{max:8,timeWindow:'1 minute'}} };
  app.post(API,rateLimit,async request => {
    const {kind,storeId,key,note = ''} = request.body || {};
    if (!['access','erase-account','erase-store'].includes(kind) || !UUID_PATTERN.test(String(key || ''))
      || (kind==='erase-store' ? !UUID_PATTERN.test(String(storeId || '')) : storeId != null)
      || typeof note !== 'string' || note.length>500) throw new ApiError(400,'privacy_invalid_request','Kiểm tra lựa chọn và ghi chú.');
    return subject(request,'submit',{kind,storeId,key,note});
  });
  for (const action of ['cancel','respond']) {
    app.post(API + '/:id/' + action,rateLimit,async request => {
      const {revision,note} = request.body || {};
      if (!UUID_PATTERN.test(request.params.id) || !Number.isInteger(revision) || revision<0 || revision>2147483646
         || (action==='respond' && (typeof note !== 'string' || !note.trim() || note.length>500))) {
        throw new ApiError(400,'privacy_invalid_request','Kiểm tra lại thông tin.');
      }
      return subject(request,action,{requestId:request.params.id,revision,note});
    });
  }
}
module.exports = { registerPrivacyRoutes };
