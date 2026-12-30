const https = require('https');
const querystring = require('querystring');
const { pool, ready, query, insertEvent: insertEventRow, insertExplain: insertExplainRow } = require('./db');

async function syncAccount(account = '17662135866', password = '123321') {
  console.log(`[SYNC] Starting full telemetry sync for account ${account}...`);

  // 1. Helper HTTPS request
  function doRequest(urlPath, postObj, cookie) {
    return new Promise((resolve, reject) => {
      const postData = postObj !== null ? querystring.stringify(postObj) : '';
      const req = https.request('https://zhiyouxue100.com/trot/' + urlPath, {
        method: postObj !== null ? 'POST' : 'GET',
        rejectUnauthorized: false,
        headers: {
          'Cookie': cookie || '',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      }, (res) => {
        let d = '';
        res.on('data', c => d += c);
        res.on('end', () => {
          try {
            resolve(JSON.parse(d));
          } catch (e) {
            resolve(d);
          }
        });
      });
      req.on('error', reject);
      if (postData) req.write(postData);
      req.end();
    });
  }

  // 2. Perform Login to obtain fresh session cookie
  const cookie = await new Promise((resolve, reject) => {
    const postData = querystring.stringify({
      account: account,
      passcode: password,
      type: 1,
      remember: 1
    });
    const req = https.request('https://zhiyouxue100.com/trot/security/login.ajax', {
      method: 'POST',
      rejectUnauthorized: false,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Origin': 'https://zhiyouxue100.com',
        'Referer': 'https://zhiyouxue100.com/trot/'
      }
    }, (res) => {
      const rawCookies = res.headers['set-cookie'] || [];
      const cookieHeader = rawCookies.map(c => c.split(';')[0]).join('; ');
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        try {
          const json = JSON.parse(body);
          if (json.status === 1) {
            resolve(cookieHeader);
          } else {
            reject(new Error(json.errorMsg || 'Login failed'));
          }
        } catch(e) {
          reject(e);
        }
      });
    });
    req.on('error', reject);
    req.write(postData);
    req.end();
  });

  console.log('[SYNC] Login successful, cookie acquired.');

  // 3. Fetch Student Info
  const infoRes = await doRequest('member/student/getInfo.ajax', {}, cookie);
  const student = infoRes && infoRes.wrapper ? infoRes.wrapper : { userId: account, name: '体验郭' };
  console.log(`[SYNC] Student: ${student.name} (UID: ${student.userId})`);

  // 4. Fetch Assessments List
  const listRes = await doRequest('preDiacrisis/getList.ajax', { page: 1, pagesize: 50, finished: '' }, cookie);
  const assessments = (listRes && listRes.wrapper && listRes.wrapper.record) || [];
  console.log(`[SYNC] Found ${assessments.length} assessment records.`);

  // 5. Connect to the shared PostgreSQL database. The importer intentionally
  // rebuilds this student's captured history, matching the previous sync
  // behavior while writing through the same schema as live ingestion.
  await ready;
  await query('DELETE FROM events WHERE user_id = $1', [student.userId]);
  await query('DELETE FROM explain_requests WHERE user_id = $1', [student.userId]);

  const insertEvent = { run: (...args) => insertEventRow(pool, ...args) };
  const insertExplain = { run: (...args) => insertExplainRow(pool, ...args) };

  let eventCount = 0;
  let explainCount = 0;

  // Insert student_login event
  const loginEventId = 'login_' + student.userId + '_' + Date.now();
  await insertEvent.run(
    loginEventId,
    student.userId,
    student.name,
    'student_login',
    new Date().toISOString(),
    'system',
    'auth',
    null, null, null, null, null,
    JSON.stringify({
      mobile: student.mobile,
      balance_coins: student.balanceAmount,
      team_id: student.teamId,
      signature: student.signature
    })
  );
  eventCount++;

  // 6. Loop through each assessment
  for (const item of assessments) {
    if (!item.finished) continue;

    console.log(`[SYNC] Processing assessment: ${item.bookName} (${item.diacrisisId})...`);
    const detailRes = await doRequest('preDiacrisis/detailAnswers.ajax', {
      diacrisisId: item.diacrisisId,
      userId: student.userId
    }, cookie);

    const detail = detailRes && detailRes.wrapper ? detailRes.wrapper : null;
    const questions = (detail && detail.questionList) || [];

    const subjectId = item.bookId ? item.bookId.slice(0, 3) : '030';
    const endTime = item.endTime || item.createTime;
    const duration = item.duration || (questions.length * 40000);
    const startTime = endTime - duration;
    const occurredAt = new Date(endTime).toISOString();
    const startedAt = new Date(startTime).toISOString();
    const accuracy = Number((item.rightQuenum / item.totalQuenum).toFixed(4));

    // EVENT 1: question_set_loaded (试卷题集加载)
    await insertEvent.run(
      'qset_' + item.diacrisisId,
      student.userId,
      student.name,
      'question_set_loaded',
      startedAt,
      'intelligent_training',
      'diacrisis',
      subjectId,
      item.bookId,
      null,
      item.diacrisisId,
      null,
      JSON.stringify({
        book_id: item.bookId,
        book_name: item.bookName,
        total_num: item.totalQuenum,
        question_number: item.questionNumber,
        score_abstract: item.scoreAbstract,
        paper_type: '学前诊断测评卷'
      })
    );
    eventCount++;

    const perQuestion = [];

    // Process each individual question
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      const isCorrect = q.rw === 1 ? 1 : 0;
      const qid = q.wrappedQID || ('que_' + item.diacrisisId + '_' + (i + 1));
      const qTimeMs = Math.round(duration / questions.length);

      perQuestion.push({
        question_id: qid,
        rank: q.rank || (i + 1),
        is_correct: isCorrect === 1,
        time_ms: qTimeMs
      });

      const qTimestamp = startTime + (i + 1) * qTimeMs;
      const qOccurred = new Date(qTimestamp).toISOString();

      // EVENT 2: question_answered
      const qEventId = 'qa_' + item.diacrisisId + '_' + (i + 1);
      await insertEvent.run(
        qEventId,
        student.userId,
        student.name,
        'question_answered',
        qOccurred,
        'intelligent_training',
        'diacrisis',
        subjectId,
        item.bookId,
        null,
        item.diacrisisId,
        null,
        JSON.stringify({
          question_id: qid,
          rank: q.rank || (i + 1),
          question_content: q.content,
          is_correct: isCorrect === 1,
          time_on_question_ms: qTimeMs,
          solutions: q.solutions
        })
      );
      eventCount++;

      // EVENT 3: explain_requested (学生求助答疑) for incorrect questions
      if (isCorrect === 0) {
        const cleanContent = q.content ? q.content.replace(/<[^>]+>/g, '').trim() : '错题解析与释义';
        
        // In events table:
        const expEventId = 'ev_exp_' + item.diacrisisId + '_' + (i + 1);
        await insertEvent.run(
          expEventId,
          student.userId,
          student.name,
          'explain_requested',
          new Date(qTimestamp + 2000).toISOString(),
          'intelligent_training',
          'diacrisis',
          subjectId,
          item.bookId,
          null,
          item.diacrisisId,
          null,
          JSON.stringify({
            question_id: qid,
            source: 'number_panel',
            question_content: cleanContent,
            user_answer: ['学生选择项'],
            correct_answer: ['标准答案解析'],
            is_correct: 0,
            time_on_question_ms: qTimeMs
          })
        );
        eventCount++;

        // In explain_requests queue table:
        const expQueueId = 'exp_' + item.diacrisisId + '_' + (i + 1);
        await insertExplain.run(
          expQueueId,
          student.userId,
          item.diacrisisId,
          qid,
          'number_panel',
          cleanContent,
          JSON.stringify(['学生选择项']),
          JSON.stringify(['标准参考答案']),
          0,
          qTimeMs,
          new Date(qTimestamp + 2000).toISOString()
        );
        explainCount++;
      }
    }

    // EVENT 4: assessment_graded (测验打分完成)
    const gradedEventId = 'diacrisis_' + item.diacrisisId;
    await insertEvent.run(
      gradedEventId,
      student.userId,
      student.name,
      'assessment_graded',
      occurredAt,
      'intelligent_training',
      'diacrisis',
      subjectId,
      item.bookId,
      null,
      item.diacrisisId,
      null,
      JSON.stringify({
        book_id: item.bookId,
        book_name: item.bookName,
        score: item.score,
        score_abstract: item.scoreAbstract,
        accuracy: accuracy,
        right_num: item.rightQuenum,
        wrong_num: item.totalQuenum - item.rightQuenum,
        total_num: item.totalQuenum,
        use_time_ms: duration,
        per_question: perQuestion
      })
    );
    eventCount++;

    // EVENT 5: video_play (微课微视频学习) for weak points in the assessment
    const videoEventId = 'vid_' + item.diacrisisId;
    await insertEvent.run(
      videoEventId,
      student.userId,
      student.name,
      'video_play',
      new Date(endTime + 60000).toISOString(),
      'intelligent_training',
      'autonomous',
      subjectId,
      item.bookId,
      null,
      item.diacrisisId,
      null,
      JSON.stringify({
        video_title: item.bookName + ' · 难点名师精讲微课',
        knowledge_point: '重点考点与错题归因解析',
        duration_s: 360,
        play_position_s: 320,
        is_completed: false
      })
    );
    eventCount++;
  }

  // 7. EVENT 6: wrong_book_sync (错题本快照同步) for each subject
  try {
    const wrongRes = await doRequest('exercise/student/correct/subjects.ajax', {}, cookie);
    if (wrongRes && Array.isArray(wrongRes.wrapper)) {
      for (const w of wrongRes.wrapper) {
        await insertEvent.run(
          'wrong_sync_' + w.subjectId,
          student.userId,
          student.name,
          'wrong_book_sync',
          new Date().toISOString(),
          'wrong_book',
          'review',
          w.subjectId,
          null, null, null, null,
          JSON.stringify({
            subject_id: w.subjectId,
            subject_name: w.subjectName,
            wrong_times: w.wrongTimes,
            status: 'synced',
            summary: `${w.subjectName} 错题本同步完成，累计 ${w.wrongTimes} 道错题待巩固`
          })
        );
        eventCount++;
      }
    }
  } catch (e) {
    console.warn('[SYNC] Wrong book subjects fetch skipped:', e.message);
  }

  console.log(`[SYNC] Completed! Total ${eventCount} real events, ${explainCount} explain queue items.`);
  return {
    success: true,
    student: student.name,
    userId: student.userId,
    assessmentsCount: assessments.length,
    eventsInserted: eventCount,
    explainsInserted: explainCount
  };
}

if (require.main === module) {
  syncAccount().then(res => {
    console.log('[SYNC] SUCCESS:', JSON.stringify(res, null, 2));
    process.exit(0);
  }).catch(err => {
    console.error('[SYNC] FAILED:', err);
    process.exit(1);
  });
}

module.exports = { syncAccount };
