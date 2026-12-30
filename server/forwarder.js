const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');

/**
 * ZhiYouXue upstream data integration.
 *
 * API specification: 智由学(1).docx (2026-10-15)
 * Base URL: https://aibx.zhiyouxuekeji.com/
 *
 * The capture pipeline has two event shapes: browser events keep result fields
 * at the event root, while imported events keep them in `payload`.  This file
 * deliberately supports both shapes so that forwarded records retain the
 * actual captured values.
 */

const DEFAULT_BASE_URL = 'https://aibx.zhiyouxuekeji.com';

const SUBJECT_MAP = {
  '010': '语文', '020': '数学', '030': '英语', '040': '科学',
  '050': '物理', '060': '化学', '070': '生物', '080': '地理',
  '090': '政治', '100': '历史'
};

const TRAINING_ENDPOINTS = {
  intelligent_training: '/api/student/zntraining',
  training: '/api/student/qjtraining',
  summer_training: '/api/student/sqtraining'
};

const IMAGE_UPLOAD_ENDPOINT = '/api/common/uploadTempImg';

function eventPayload(event) {
  return event && event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
    ? event.payload
    : {};
}

function valueOf(event, payload, ...names) {
  for (const source of [event || {}, payload || {}]) {
    for (const name of names) {
      const value = source[name];
      if (value !== undefined && value !== null && value !== '') return value;
    }
  }
  return undefined;
}

function asString(value, fallback = '') {
  return value === undefined || value === null ? fallback : String(value).trim();
}

function asNonNegativeInteger(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.round(number) : fallback;
}

function asRate(value, fallback = 0) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  // Some upstream pages expose percentages (for example 80) instead of 0.8.
  const rate = number > 1 && number <= 100 ? number / 100 : number;
  return Math.max(0, Math.min(1, rate));
}

function formatDuration(milliseconds) {
  const numeric = Number(milliseconds);
  const totalSeconds = Number.isFinite(numeric) && numeric > 0
    ? Math.floor(numeric / 1000)
    : 0;
  const hours = String(Math.floor(totalSeconds / 3600)).padStart(2, '0');
  const minutes = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, '0');
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

function normalizePracticeTime(value, unit = 'milliseconds') {
  if (typeof value === 'string') {
    const match = value.trim().match(/^(\d{1,}):(\d{1,2}):(\d{1,2})$/);
    if (match) {
      const hours = String(Number(match[1])).padStart(2, '0');
      const minutes = String(Number(match[2])).padStart(2, '0');
      const seconds = String(Number(match[3])).padStart(2, '0');
      if (Number(minutes) < 60 && Number(seconds) < 60) return `${hours}:${minutes}:${seconds}`;
    }
  }

  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return null;
  return formatDuration(unit === 'seconds' ? numeric * 1000 : numeric);
}

function practiceTimeOf(event, payload) {
  const explicit = valueOf(event, payload, 'practice_time');
  const normalizedExplicit = normalizePracticeTime(explicit);
  if (normalizedExplicit) return normalizedExplicit;

  const milliseconds = valueOf(event, payload, 'use_time_ms', 'duration_ms', 'time_on_question_ms');
  const normalizedMilliseconds = normalizePracticeTime(milliseconds);
  if (normalizedMilliseconds) return normalizedMilliseconds;

  const seconds = valueOf(event, payload, 'watched_duration_s', 'play_position_s', 'duration_s', 'duration');
  const normalizedSeconds = normalizePracticeTime(seconds, 'seconds');
  return normalizedSeconds || '00:00:00';
}

function calculateDolevel(accuracy) {
  if (accuracy >= 0.95) return 10; // 清华/北大
  if (accuracy >= 0.85) return 9;  // 重点大学
  if (accuracy >= 0.75) return 8;  // 一本
  if (accuracy >= 0.60) return 7;  // 二本
  if (accuracy >= 0.40) return 6;  // 三本
  return 5;                        // 未上榜
}

function calculateChallengeLevel(accuracy) {
  if (accuracy >= 0.85) return 4;
  if (accuracy >= 0.70) return 3;
  if (accuracy >= 0.50) return 2;
  return 1;
}

function longestCorrectStreak(questions) {
  if (!Array.isArray(questions)) return 0;
  let longest = 0;
  let current = 0;
  for (const question of questions) {
    const isCorrect = question && (question.is_correct === true || question.is_correct === 1 || question.questionResult === '1');
    current = isCorrect ? current + 1 : 0;
    longest = Math.max(longest, current);
  }
  return longest;
}

function resolveTrainingCounts(event, payload) {
  const suppliedRight = valueOf(event, payload, 'right_num', 'rightNum');
  const suppliedWrong = valueOf(event, payload, 'wrong_num', 'wrongNum');
  const total = asNonNegativeInteger(valueOf(event, payload, 'total_num', 'totalNum', 'practice_num'), 0);
  const suppliedAccuracy = valueOf(event, payload, 'accuracy', 'right_rate');
  const rightNum = suppliedRight === undefined
    ? Math.round(total * asRate(suppliedAccuracy, 0))
    : asNonNegativeInteger(suppliedRight);
  const wrongNum = suppliedWrong === undefined
    ? Math.max(0, total - rightNum)
    : asNonNegativeInteger(suppliedWrong);
  const resolvedTotal = total || rightNum + wrongNum;
  const accuracy = suppliedAccuracy === undefined
    ? (resolvedTotal > 0 ? rightNum / resolvedTotal : 0)
    : asRate(suppliedAccuracy, 0);

  return { accuracy, rightNum, wrongNum, total: resolvedTotal };
}

function sharedFields(event, payload) {
  const subjectId = asString(valueOf(event, payload, 'subject_id', 'subjectId'));
  return {
    userName: asString(valueOf(event, payload, 'user_name', 'userName', 'student_name', 'studentName')),
    mobile: asString(valueOf(event, payload, 'mobile', 'account', 'user_id', 'userId')),
    subjectName: asString(valueOf(event, payload, 'subject_name', 'subjectName')) || SUBJECT_MAP[subjectId] || '',
    bookName: asString(valueOf(event, payload, 'book_name', 'bookName')),
    knowledge: asString(valueOf(event, payload, 'knowledge', 'knowledge_name', 'knowledgeName', 'knowledge_point')),
    type: asString(valueOf(event, payload, 'mode')) === 'task' || event.mode === 'task' ? 2 : 1
  };
}

/**
 * Convert a captured event into one documented upstream request, or return
 * null when the API specification has no endpoint for that event/module.
 */
function createForwardRequest(event) {
  if (!event || !event.event_type) return null;

  const payload = eventPayload(event);
  const common = sharedFields(event, payload);

  if (event.event_type === 'assessment_graded' || event.event_type === 'assessment_submitted') {
    const moduleName = asString(valueOf(event, payload, 'module')) || asString(event.module) || 'intelligent_training';
    const endpoint = TRAINING_ENDPOINTS[moduleName];
    if (!endpoint) return null;

    const { accuracy, rightNum, wrongNum, total } = resolveTrainingCounts(event, payload);
    const practice_time = practiceTimeOf(event, payload);

    if (moduleName === 'training') {
      const suppliedStreak = valueOf(event, payload, 'continuous_right', 'continuousRight', 'max_consecutive_right');
      const suppliedChallenge = valueOf(event, payload, 'challengelevel', 'challenge_level');
      const questions = valueOf(event, payload, 'per_question', 'questionResultSet');
      return {
        endpoint,
        payload: {
          userName: common.userName,
          mobile: common.mobile,
          // The field is documented as an array in one table, but its example
          // and description define an HH:mm:ss string; use that wire format.
          practice_time,
          subjectName: common.subjectName,
          bookName: common.bookName,
          type: common.type,
          right_rate: accuracy.toFixed(2),
          practice_num: String(total),
          continuous_right: String(suppliedStreak === undefined
            ? longestCorrectStreak(questions)
            : asNonNegativeInteger(suppliedStreak)),
          knowledge: common.knowledge,
          challengelevel: suppliedChallenge === undefined
            ? calculateChallengeLevel(accuracy)
            : Math.max(1, Math.min(4, asNonNegativeInteger(suppliedChallenge, 1)))
        }
      };
    }

    return {
      endpoint,
      payload: {
        userName: common.userName,
        mobile: common.mobile,
        practice_time,
        right_num: rightNum,
        wrong_num: wrongNum,
        subjectName: common.subjectName,
        bookName: common.bookName,
        type: common.type,
        knowledge: common.knowledge,
        dolevel: calculateDolevel(accuracy)
      }
    };
  }

  if (event.event_type === 'video_play' || event.event_type === 'video_complete') {
    return {
      endpoint: '/api/student/watchvideo',
      payload: {
        userName: common.userName,
        mobile: common.mobile,
        practice_time: practiceTimeOf(event, payload),
        knowledge: common.knowledge
      }
    };
  }

  if (event.event_type === 'wrong_book_sync') {
    const wrongNum = asNonNegativeInteger(valueOf(event, payload, 'wrong_num', 'wrongNum', 'wrong_times', 'wrongTimes'));
    return {
      endpoint: '/api/student/wrongnotebook',
      payload: {
        userName: common.userName,
        mobile: common.mobile,
        right_num: asNonNegativeInteger(valueOf(event, payload, 'right_num', 'rightNum')),
        wrong_num: wrongNum,
        subjectName: common.subjectName
      }
    };
  }

  return null;
}

function postRequest(endpointUrl, body, headers, successCodes) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    try {
      const parsed = new URL(endpointUrl);
      const client = parsed.protocol === 'https:' ? https : http;
      const request = client.request(parsed, {
        method: 'POST',
        headers
      }, (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { body += chunk; });
        response.on('end', () => {
          try {
            const data = JSON.parse(body);
            // The five student endpoints in the clarified documentation use
            // `code: 1` for success; the image endpoint uses `code: 200`.
            const code = data && data.code;
            finish({
              ok: response.statusCode >= 200 && response.statusCode < 300 && successCodes.includes(String(code)),
              status: response.statusCode,
              data
            });
          } catch {
            finish({ ok: false, status: response.statusCode, raw: body });
          }
        });
      });

      request.on('error', (error) => finish({ ok: false, error: error.message }));
      request.setTimeout(8000, () => {
        request.destroy();
        finish({ ok: false, error: 'Request timeout' });
      });
      request.write(body);
      request.end();
    } catch (error) {
      finish({ ok: false, error: error.message });
    }
  });
}

function postJson(endpointUrl, payload) {
  const body = JSON.stringify(payload);
  return postRequest(endpointUrl, body, {
    Accept: 'application/json',
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'User-Agent': 'ZhiYouXueClient/1.0'
  }, ['1']);
}

function localFilePath(filePath) {
  const value = String(filePath || '').trim();
  if (!value.startsWith('file://')) return value;

  // Accept both file:///C:/... URLs and the documentation's file://C:\... form.
  const withoutScheme = value.slice('file://'.length);
  if (/^[A-Za-z]:[\\/]/.test(withoutScheme)) return decodeURIComponent(withoutScheme);
  try {
    let pathname = decodeURIComponent(new URL(value).pathname);
    if (/^\/[A-Za-z]:\//.test(pathname)) pathname = pathname.slice(1);
    return pathname.replace(/\//g, path.sep);
  } catch {
    return decodeURIComponent(withoutScheme);
  }
}

/**
 * Upload an image using the documented multipart field name `img`.
 * This is intentionally explicit rather than folded into event forwarding:
 * the tracker currently has no image event, but callers can use the complete
 * documented API without reimplementing multipart encoding.
 */
async function uploadTempImage(filePath, baseUrl = DEFAULT_BASE_URL) {
  const resolvedPath = localFilePath(filePath);
  if (!resolvedPath) throw new Error('Image file path is required');

  const image = await fs.promises.readFile(resolvedPath);
  const extension = path.extname(resolvedPath).toLowerCase();
  const contentTypes = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp'
  };
  const boundary = `----ZhiYouXueClient${Date.now().toString(16)}`;
  const filename = path.basename(resolvedPath) || 'upload.bin';
  const prefix = Buffer.from(
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="img"; filename="${filename.replace(/["\r\n]/g, '_')}"\r\n` +
    `Content-Type: ${contentTypes[extension] || 'application/octet-stream'}\r\n\r\n`,
    'utf8'
  );
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const body = Buffer.concat([prefix, image, suffix]);
  const configuredBaseUrl = asString(baseUrl) || DEFAULT_BASE_URL;
  const endpointUrl = new URL(IMAGE_UPLOAD_ENDPOINT, `${configuredBaseUrl.replace(/\/+$/, '')}/`).toString();
  const result = await postRequest(endpointUrl, body, {
    Accept: 'application/json',
    'Content-Type': `multipart/form-data; boundary=${boundary}`,
    'Content-Length': body.length,
    'User-Agent': 'ZhiYouXueClient/1.0'
  }, ['200']);
  return { endpoint: IMAGE_UPLOAD_ENDPOINT, filePath: resolvedPath, result };
}

async function forwardEvent(event, baseUrl = DEFAULT_BASE_URL) {
  const request = createForwardRequest(event);
  if (!request) return null;

  const configuredBaseUrl = asString(baseUrl) || DEFAULT_BASE_URL;
  const endpointUrl = new URL(request.endpoint, `${configuredBaseUrl.replace(/\/+$/, '')}/`).toString();
  const result = await postJson(endpointUrl, request.payload);
  return { ...request, result };
}

module.exports = {
  DEFAULT_BASE_URL,
  SUBJECT_MAP,
  createForwardRequest,
  forwardEvent,
  postJson,
  uploadTempImage,
  formatDuration,
  normalizePracticeTime,
  calculateDolevel,
  calculateChallengeLevel,
  longestCorrectStreak
};
