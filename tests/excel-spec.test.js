const assert = require('node:assert/strict');
const test = require('node:test');
const http = require('node:http');
const crypto = require('node:crypto');

const { buildEvent, computeEvaluation } = require('../src/extractors');

test('computes evaluation tiers across intelligent, strong-foundation, and sync modes', () => {
  assert.equal(computeEvaluation('intelligent_training', 0.96), '清华北大');
  assert.equal(computeEvaluation('intelligent_training', 0.88), '重点大学');
  assert.equal(computeEvaluation('intelligent_training', 0.75), '一本大学');
  assert.equal(computeEvaluation('intelligent_training', 0.62), '二本大学');
  assert.equal(computeEvaluation('intelligent_training', 0.45), '三本大学');
  assert.equal(computeEvaluation('intelligent_training', 0.2), '榜上无名');

  assert.equal(computeEvaluation('training', 0.9), '最强王者');
  assert.equal(computeEvaluation('training', 0.72), '黄金');
  assert.equal(computeEvaluation('training', 0.55), '白银');
  assert.equal(computeEvaluation('training', 0.25), '青铜');
  assert.equal(computeEvaluation('training', 0), '闯关失败');

  assert.equal(computeEvaluation('sync_training', 0.97), '状元');
  assert.equal(computeEvaluation('sync_training', 0.86), '榜眼');
  assert.equal(computeEvaluation('sync_training', 0.76), '探花');
  assert.equal(computeEvaluation('sync_training', 0.61), '举人');
  assert.equal(computeEvaluation('sync_training', 0.41), '秀才');
  assert.equal(computeEvaluation('sync_training', 0.2), '闯关失败');
});

test('extracts subject statuses and expiry dates from product_list_loaded', () => {
  const ev = buildEvent(
    'https://zhiyouxue100.com/trot/student/index.ajax',
    'GET',
    '',
    JSON.stringify({
      wrapper: {
        product: [
          { subjectName: '智能数学', subjectId: '020', isTrial: true },
          { subjectName: '强基数学', subjectId: '020', expireTime: '2027-11-03' }
        ]
      }
    }),
    200
  );
  assert.equal(ev.event_type, 'product_list_loaded');
  assert.equal(ev.products[0].subject_status, '试用中');
  assert.equal(ev.products[1].expire_date, '2027/11/03');
  assert.match(ev.products[1].subject_status, /开通中.*2027\/11\/03/);
});

test('extracts task list and unit tree structures', () => {
  const taskEv = buildEvent(
    'https://zhiyouxue100.com/trot/mission/list.ajax',
    'GET',
    '',
    JSON.stringify({
      wrapper: {
        list: [{
          missionId: 't-1',
          unitName: '2.1代入消元法',
          bookName: '数学鲁教版七下',
          subjectName: '智能数学',
          taskType: 1,
          targetLevelName: '清华北大',
          highestScoreAbstract: '一本大学',
          status: 1
        }]
      }
    }),
    200
  );
  assert.equal(taskEv.event_type, 'task_list_sync');
  assert.equal(taskEv.tasks.length, 1);
  assert.equal(taskEv.tasks[0].task_status, '进行中');
  assert.equal(taskEv.tasks[0].task_goal, '清华北大');

  const treeEv = buildEvent(
    'https://zhiyouxue100.com/trot/unit/tree.ajax',
    'GET',
    '',
    JSON.stringify({
      wrapper: {
        bookName: '数学青岛版五上',
        units: [{
          unitId: '020005001595019001',
          unitName: '一、方向与位置',
          chapters: [
            { unitId: '020005001595019001001', unitName: '1. 用数对表示位置' },
            { unitId: '020005001595019001002', unitName: '2. 根据方向与距离' }
          ]
        }]
      }
    }),
    200
  );
  assert.equal(treeEv.event_type, 'unit_tree_loaded');
  assert.equal(treeEv.total_chapters, 2);
  assert.equal(treeEv.units[0].chapters.length, 2);
});

test('classifies video playback categories', () => {
  const ev = buildEvent(
    'https://zhiyouxue100.com/trot/video/play',
    'POST',
    JSON.stringify({ title: '勾股定理 解题思路讲解', knowledge: '勾股定理', duration: 180 }),
    JSON.stringify({ code: 1 }),
    200
  );
  assert.equal(ev.event_type, 'video_play');
  assert.equal(ev.video_category, 'solution_thinking');
});

test('end-to-end APIs: ingest, explain screenshot+feedback, progress/detail analytics, and fullscreen notifications', async () => {
  // Load .env if DATABASE_URL not set
  if (!process.env.DATABASE_URL) {
    const fs = require('node:fs');
    const path = require('node:path');
    const envFile = path.join(__dirname, '..', '.env');
    if (fs.existsSync(envFile)) {
      for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
        if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
      }
    }
  }

  const db = require('../server/db');
  await db.ready;

  const TEST_USER = '99990001';
  const TEST_NOTIF_PREFIX = 'TestNotif_99990001_';
  const port = 3456;
  process.env.PORT = String(port);

  // Start server on test port
  const { server } = require('../server/server');

  function reqJson(method, urlPath, body) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {})
        }
      }, (res) => {
        let raw = '';
        res.on('data', c => { raw += c; });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, data: JSON.parse(raw) });
          } catch (e) {
            resolve({ status: res.statusCode, raw });
          }
        });
      });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  }

  try {
    // Wait briefly for Express listen
    await new Promise(r => setTimeout(r, 300));

    // Clean any leftovers for TEST_USER
    await db.query('DELETE FROM events WHERE user_id = $1', [TEST_USER]);
    await db.query('DELETE FROM explain_requests WHERE user_id = $1', [TEST_USER]);
    await db.query('DELETE FROM notification_acks WHERE user_id = $1', [TEST_USER]);
    await db.query('DELETE FROM fullscreen_notifications WHERE target_user_id = $1', [TEST_USER]);

    // 1. Ingest assessments (simulate streak: 88% -> 100% -> 100% -> 75% -> 100% -> 100% -> 100% => max_consecutive_perfect = 3)
    const accuracies = [0.88, 1.0, 1.0, 0.75, 1.0, 1.0, 1.0];
    const events = accuracies.map((acc, idx) => ({
      event_id: crypto.randomUUID(),
      user_id: TEST_USER,
      user_name: '测试同学',
      event_type: 'assessment_graded',
      occurred_at: new Date(Date.now() + idx * 1000).toISOString(),
      module: 'intelligent_training',
      mode: 'autonomous',
      subject_id: '020',
      subject_name: 'Mathematics',
      book_id: '020005001595019',
      book_name: '数学青岛版五上（五四制）',
      unit_id: '020005001595019003001',
      unit_name: '1. 长方体和正方体的认识',
      accuracy: acc,
      total_num: 8,
      right_num: Math.round(acc * 8),
      wrong_num: 8 - Math.round(acc * 8),
      use_time_ms: 120000
    }));
    const ingestRes = await reqJson('POST', '/api/ingest', { events });
    assert.equal(ingestRes.status, 202);
    assert.equal(ingestRes.data.received, 7);

    // 2. Verify Sheet 9 & Sheet 10 analytics
    const progRes = await reqJson('GET', `/api/analytics/progress?user_id=${TEST_USER}`);
    assert.equal(progRes.status, 200);
    assert.equal(progRes.data.progress_overview.length, 1);
    assert.equal(progRes.data.progress_overview[0].total_challenges, 7);

    const detailRes = await reqJson('GET', `/api/analytics/training-detail?user_id=${TEST_USER}&module=intelligent_training`);
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.data.details.length, 1);
    assert.equal(detailRes.data.details[0].max_consecutive_perfect, 3);
    assert.equal(detailRes.data.details[0].recent_8_levels.length, 7);
    assert.match(detailRes.data.details[0].error_url, /unitId=020005001595019003001/);

    // 3. Explain request with screenshot + feedback
    const expId = crypto.randomUUID();
    const expRes = await reqJson('POST', '/api/explain-request', {
      event_id: expId,
      user_id: TEST_USER,
      user_name: '测试同学',
      question_number: 3,
      question_id: 'q-test-3',
      source: 'side_panel',
      screenshot_data: 'data:image/png;base64,iVBORw0KGgo=',
      imgkey: 'test-img-key-123',
      module: 'intelligent_training',
      subject_id: '020',
      subject_name: '数学',
      book_name: '数学青岛版五上',
      unit_name: '1. 长方体和正方体的认识'
    });
    assert.equal(expRes.status, 202);

    const fbRes = await reqJson('POST', '/api/explain-feedback', {
      event_id: expId,
      user_id: TEST_USER,
      question_id: 'q-test-3',
      feedback: '学会了',
      consult_duration_ms: 45000
    });
    assert.equal(fbRes.status, 200, JSON.stringify(fbRes.data || fbRes.raw));
    assert.equal(fbRes.data.updated.feedback, '学会了');
    assert.equal(fbRes.data.updated.consult_duration_ms, 45000);

    // 4. Fullscreen Notification (Sheet 11) bidirectional flow + borderless/audio/preview
    const previewRes = await reqJson('POST', '/api/notifications/preview', {
      title: `${TEST_NOTIF_PREFIX}测试预览`,
      content: '测试无边框图片与声音按钮',
      borderless_image: true,
      auto_play_audio: true,
      action_buttons: ['我知道了', '去查看']
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.data.ok, true);
    assert.equal(previewRes.data.notification.borderless_image, true);
    assert.equal(previewRes.data.notification.auto_play_audio, true);
    assert.equal(previewRes.data.notification.image_url, '/assets/notify-test-banner.svg');

    const notifRes = await reqJson('POST', '/api/notifications', {
      target_user_id: TEST_USER,
      title: `${TEST_NOTIF_PREFIX}错题提醒`,
      content: '请查看第3题讲解',
      image_url: '/assets/notify-test-banner.svg',
      borderless_image: true,
      auto_play_audio: true,
      action_buttons: ['我知道了', '去练习']
    });
    assert.equal(notifRes.status, 201);
    assert.equal(notifRes.data.borderless_image, true);
    assert.equal(notifRes.data.auto_play_audio, true);
    const notifId = notifRes.data.notification_id;

    const pending1 = await reqJson('GET', `/api/notifications/pending?user_id=${TEST_USER}`);
    assert.equal(pending1.status, 200);
    assert.ok(pending1.data.notifications.some(n => n.notification_id === notifId));

    const ackRes = await reqJson('POST', `/api/notifications/${notifId}/ack`, {
      user_id: TEST_USER,
      user_name: '测试同学',
      action_taken: '我知道了',
      reply_text: '已收到',
      duration_ms: 3200
    });
    assert.equal(ackRes.status, 201);

    const pending2 = await reqJson('GET', `/api/notifications/pending?user_id=${TEST_USER}`);
    assert.equal(pending2.status, 200);
    assert.ok(!pending2.data.notifications.some(n => n.notification_id === notifId));

    // 5. Window return-learning HTTP endpoint
    const retRes = await reqJson('POST', '/api/window/return-learning', { feedback: '学会了' });
    assert.equal(retRes.status, 200);
    assert.equal(retRes.data.ok, true);
  } finally {
    await db.query('DELETE FROM events WHERE user_id = $1', [TEST_USER]);
    await db.query('DELETE FROM explain_requests WHERE user_id = $1', [TEST_USER]);
    await db.query('DELETE FROM notification_acks WHERE user_id = $1', [TEST_USER]);
    await db.query('DELETE FROM fullscreen_notifications WHERE target_user_id = $1', [TEST_USER]);
    await db.pool.end();
    if (server && server.close) await new Promise(r => server.close(r));
  }
});
