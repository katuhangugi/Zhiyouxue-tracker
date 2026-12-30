const assert = require('node:assert/strict');
const test = require('node:test');

const { buildEvent, match } = require('../src/extractors');

test('classifies detailAnswers paper responses as question-set loads', () => {
  const url = 'https://zhiyouxue100.com/trot/preDiacrisis/detailAnswers.ajax';
  assert.equal(match(url), 'question_set_loaded');

  const event = buildEvent(url, 'POST', '', JSON.stringify({
    wrapper: {
      diacrisisId: 'paper-1',
      unitId: 'unit-1',
      questionList: [{
        wrappedQID: 'wrapped-1',
        questionId: 'question-1',
        content: '2 + 2 = ?',
        answers: [{ answerId: 'a', answerContent: '4', iscorrect: 1 }]
      }]
    }
  }), 200);

  assert.equal(event.event_type, 'question_set_loaded');
  assert.equal(event.challenge_id, 'paper-1');
  assert.equal(event.questions.length, 1);
  assert.equal(event.questions[0].answers[0].correct, 1);
});

test('promotes score records to assessment events', () => {
  const event = buildEvent(
    'https://zhiyouxue100.com/trot/preDiacrisis/getList.ajax',
    'POST',
    '',
    JSON.stringify({
      wrapper: {
        record: [{
          diacrisisId: 'paper-2',
          score: 8,
          totalQuenum: 10,
          rightQuenum: 8,
          finished: true
        }]
      }
    }),
    200
  );

  assert.equal(event.event_type, 'assessment_graded');
  assert.equal(event.challenge_id, 'paper-2');
  assert.equal(event.score, 8);
  assert.equal(event.total_num, 10);
  assert.equal(event.right_num, 8);
});

test('uses response shape when a score endpoint is renamed', () => {
  const event = buildEvent(
    'https://zhiyouxue100.com/api/student/submitPaper',
    'POST',
    '',
    JSON.stringify({ data: { score: 9, totalNum: 10, rightNum: 9 } }),
    200
  );

  assert.equal(event.event_type, 'assessment_graded');
  assert.equal(event.accuracy, 0.9);
});

test('accepts top-level paper arrays', () => {
  const event = buildEvent(
    'https://zhiyouxue100.com/api/student/paperQuestions',
    'GET',
    '',
    JSON.stringify([{ questionId: 'question-3', content: 'x', options: [] }]),
    200
  );

  assert.equal(event.event_type, 'question_set_loaded');
  assert.equal(event.questions[0].que_id, 'question-3');
});

test('captures product catalog modules and normalized subjects', () => {
  const event = buildEvent(
    'https://zhiyouxue100.com/trot/student/index.ajax',
    'GET',
    '',
    JSON.stringify({
      wrapper: {
        product: [{ subjectName: '\u667a\u80fd\u6570\u5b66', subjectId: '020', bookId: 'book-intelligent', appType: 1 }],
        synProduct: [{ subjectName: '\u540c\u6b65\u8bad\u7ec3\u6570\u5b66', subjectId: '020', bookId: 'book-sync', appType: 2 }]
      }
    }),
    200
  );

  assert.equal(event.event_type, 'product_list_loaded');
  assert.equal(event.module, 'intelligent_training');
  assert.deepEqual(event.available_modules, ['intelligent_training', 'sync_training']);
  assert.deepEqual(event.products.map(row => [row.module, row.subject_id, row.subject_name]), [
    ['intelligent_training', '020', 'Mathematics'],
    ['sync_training', '020', 'Mathematics']
  ]);
});

test('captures summer scoreboards and unit progress', () => {
  const event = buildEvent(
    'https://zhiyouxue100.com/trot/summer_training/score',
    'GET',
    '',
    JSON.stringify({
      wrapper: {
        cTimes: 0,
        rate: '0%',
        cTime: 0,
        avgCTime: 0,
        productInfo: {
          subjectId: '010',
          bookId: 'book-summer',
          bookName: '\u8bed\u6587\u6691\u5047\u7248',
          scores: [{ score: 5, challengeTimes: 0, accuracy: null }]
        },
        xUnitScoreDTOs: [{ punitId: 'part-1', unitScoreDTOs: [{ unitId: 'unit-1', scoreNum: [0, 0, 0] }] }]
      }
    }),
    200
  );

  assert.equal(event.event_type, 'scoreboard_loaded');
  assert.equal(event.module, 'summer_training');
  assert.equal(event.subject_id, '010');
  assert.equal(event.score_progress.rate, 0);
  assert.equal(event.score_option_count, 1);
  assert.equal(event.unit_group_count, 1);
});

test('keeps strong-foundation module and subject metadata on scores', () => {
  const event = buildEvent(
    'https://zhiyouxue100.com/trot/qjtraining/submitPaper',
    'POST',
    '',
    JSON.stringify({
      data: {
        score: 8,
        totalNum: 10,
        rightNum: 8,
        subjectId: '030',
        bookId: '030010001',
        bookName: 'English practice',
        questionResults: [{ questionId: 'q-1', result: '1' }]
      }
    }),
    200
  );

  assert.equal(event.module, 'training');
  assert.equal(event.subject_id, '030');
  assert.equal(event.subject_name, '英语');
  assert.equal(event.book_id, '030010001');
  assert.equal(event.per_question.length, 1);
});

test('reads intensive-training score fields from the submit request', () => {
  const event = buildEvent(
    'https://zhiyouxue100.com/trot/qjtraining/savePractice',
    'POST',
    JSON.stringify({
      right_rate: '0.8',
      practice_num: '5',
      continuous_right: '3',
      challengelevel: 2,
      practice_time: '00:00:38',
      subjectName: '数学',
      bookName: 'Math practice',
      type: 1
    }),
    JSON.stringify({ code: 1, msg: 'Success', data: null }),
    200
  );

  assert.equal(event.event_type, 'assessment_graded');
  assert.equal(event.module, 'training');
  assert.equal(event.subject_id, '020');
  assert.equal(event.subject_name, 'Mathematics');
  assert.equal(event.book_name, 'Math practice');
  assert.equal(event.total_num, '5');
  assert.equal(event.right_num, 4);
  assert.equal(event.wrong_num, 1);
  assert.equal(event.accuracy, 0.8);
  assert.equal(event.use_time_ms, 38000);
});

test('captures intensive-training paper loads as question sets', () => {
  const event = buildEvent(
    'https://zhiyouxue100.com/trot/qjtraining/getQuestionList',
    'POST',
    JSON.stringify({ subjectName: '英语', bookName: 'English practice' }),
    JSON.stringify({ data: { questionList: [
      { questionTeamId: 'q-1', questionContent: 'Choose one', options: [] },
      { questionTeamId: 'q-2', questionContent: 'Choose two', options: [] }
    ] } }),
    200
  );

  assert.equal(event.event_type, 'question_set_loaded');
  assert.equal(event.module, 'training');
  assert.equal(event.subject_id, '030');
  assert.equal(event.questions.length, 2);
  assert.equal(event.questions[0].que_id, 'q-1');
});

test('keeps paper questions when they are present in the load request', () => {
  const event = buildEvent(
    'https://zhiyouxue100.com/trot/qjtraining/loadPaper',
    'POST',
    JSON.stringify({
      subjectName: '数学',
      questionList: [{ questionId: 'q-request', content: '1 + 1 = ?' }]
    }),
    JSON.stringify({ code: 1, msg: 'Success', data: null }),
    200
  );

  assert.equal(event.event_type, 'question_set_loaded');
  assert.equal(event.questions.length, 1);
  assert.equal(event.questions[0].que_id, 'q-request');
});

test('uses the active English training context on login events', () => {
  global.window = {
    __zyxContext: {
      module: 'intelligent_training',
      subject_id: '030',
      subject_name: 'English'
    },
    PAGEUSER: {}
  };

  try {
    const event = buildEvent(
      'https://zhiyouxue100.com/trot/security/login.ajax',
      'POST',
      'account=73012322115',
      JSON.stringify({ wrapper: { userId: '73012322115', name: 'Tian Jiayi', balanceAmount: 27 } }),
      200
    );

    assert.equal(event.event_type, 'student_login');
    assert.equal(event.module, 'intelligent_training');
    assert.equal(event.subject_id, '030');
    assert.equal(event.subject_name, 'English');
    assert.equal(event.balance_coins, 27);
    assert.equal(event.points, 27);
  } finally {
    delete global.window;
  }
});


test('does not treat a login mobile number as a student ID', () => {
  global.window = { PAGEUSER: { account: '73012322115', userName: 'Tian Jiayi' }, __zyxContext: {} };
  try {
    const event = buildEvent(
      'https://zhiyouxue100.com/trot/security/login.ajax',
      'POST',
      'mobile=13800138000',
      JSON.stringify({ wrapper: { name: 'Tian Jiayi' } }),
      200
    );
    assert.equal(event.user_id, '73012322115');
    assert.notEqual(event.user_id, '13800138000');
  } finally {
    delete global.window;
  }
});
test('infers intelligent training from its score fields without route context', () => {
  const event = buildEvent(
    'https://zhiyouxue100.com/trot/submitPractice',
    'POST',
    JSON.stringify({
      right_num: '4',
      wrong_num: '1',
      subjectName: '英语'
    }),
    JSON.stringify({ code: 1, msg: 'Success', data: null }),
    200
  );

  assert.equal(event.event_type, 'assessment_graded');
  assert.equal(event.module, 'intelligent_training');
  assert.equal(event.subject_id, '030');
  assert.equal(event.total_num, undefined);
  assert.equal(event.right_num, '4');
  assert.equal(event.wrong_num, '1');
});

test('keeps the active intelligent-training context ahead of generic practice fields', () => {
  global.window = {
    __zyxContext: {
      module: 'intelligent_training',
      subject_id: '020',
      subject_name: 'Mathematics'
    },
    PAGEUSER: {}
  };

  try {
    const event = buildEvent(
      'https://zhiyouxue100.com/trot/submitPractice',
      'POST',
      JSON.stringify({ practice_num: 5, right_rate: 0.8 }),
      JSON.stringify({ code: 1, msg: 'Success', data: null }),
      200
    );

    assert.equal(event.event_type, 'assessment_graded');
    assert.equal(event.module, 'intelligent_training');
    assert.equal(event.subject_id, '020');
    assert.equal(event.subject_name, 'Mathematics');
  } finally {
    delete global.window;
  }
});

test('normalizes single-question answer fields from the request', () => {
  const event = buildEvent(
    'https://zhiyouxue100.com/trot/answer/submit',
    'POST',
    JSON.stringify({
      questionTeamId: 'q-single',
      questionContent: 'Choose the correct answer',
      userAnswer: 'B',
      isCorrect: '1',
      questionAnswerTime: '4200'
    }),
    JSON.stringify({ code: 1, msg: 'Success', data: null }),
    200
  );

  assert.equal(event.event_type, 'question_answered');
  assert.equal(event.question_id, 'q-single');
  assert.equal(event.question_content, 'Choose the correct answer');
  assert.deepEqual(event.user_answer, ['B']);
  assert.equal(event.is_correct, true);
  assert.equal(event.time_on_question_ms, 4200);
});

