(function () {
  const SUBJECT_MAP = {
    '010': '语文', '020': '数学', '030': '英语', '040': '科学',
    '050': '物理', '060': '化学', '070': '生物', '080': '地理',
    '090': '政治', '100': '历史'
  };

  // URL patterns — update these when the site changes
  // Match the endpoint families used by the web app.  The site has changed
  // names between challenge, pre-diagnosis, and practice pages, so matching
  // only one literal URL silently drops otherwise valid student activity.
  const PATTERNS = [
    { name: 'login',       re: /(security\/login|member\/student\/getInfo)/i, event: 'student_login' },
    { name: 'help',        re: /(explain|doubt|help|askai|aihelp|answerhelp|questionhelp|seekhelp|getanswer|getexplanation|getanalysis|answeranalysis|aianswer)/i, event: 'explain_requested' },
    { name: 'viewparsing', re: /(viewparsing|analysis|parsing|solution)/i, event: 'explanation_viewed' },
    { name: 'videoComplete', re: /(video|media)[^?#]*(?:complete|completed|ended|finish|finished|end)/i, event: 'video_complete' },
    { name: 'videoPause', re: /(video|media)[^?#]*(?:pause|paused|stop|stopped)/i, event: 'video_pause' },
    { name: 'video',       re: /(playvideo|watchvideo|video(?:\/|_|-)?(?:play|start|progress|record)|media(?:\/|_|-)?play)/i, event: 'video_play' },
    { name: 'wrong',       re: /(wrongbook|wrong[-_]?notebook|wrong|mistake|errorbook|error[-_]?question|exercise\/student\/correct|correct\/subjects)/i, event: 'wrong_book_sync' },
    { name: 'assessment',  re: /((?:challenge|assessment|exam|test|quiz|paper|diacrisis|prediacrisis|pre[-_]?diacrisis|qjtraining|zntraining|sqtraining|summer[_-]?training)[^?#]*(?:submit|finish|score|result|grade|complete|report|evaluate|grading)|(?:submit|finish|score|result|grade|complete|report|evaluate|grading)[^?#]*(?:challenge|assessment|exam|test|quiz|paper|diacrisis|prediacrisis|pre[-_]?diacrisis|qjtraining|zntraining|sqtraining|summer[_-]?training)|(?:submit(?:paper|test|exam)|finish(?:paper|test|exam)|(?:get|query|load)(?:score|result|grade|report)|(?:save|post)(?:test|exam|assessment)(?:result|score)?))/i, event: 'assessment_graded' },
    // Keep this ahead of the answer rule.  `detailAnswers.ajax` is a paper
    // response, not a single-answer submission.
    { name: 'questionSet', re: /((?:quest|question|paper|test|exam|challenge|practice|exercise|diacrisis|prediacrisis|pre[-_]?diacrisis|qjtraining|zntraining|sqtraining|summer[_-]?training)[^?#]*(?:list|load|get|start|detail|paper|questions?|answers?|set)|(?:list|load|get|start|detail|answers?)[^?#]*(?:quest|question|paper|test|exam|challenge|practice|diacrisis|prediacrisis|pre[-_]?diacrisis|qjtraining|zntraining|sqtraining|summer[_-]?training))/i, event: 'question_set_loaded' },
    { name: 'answer',      re: /((?:question|quest|answer|option|choice|practice|exercise)[^?#]*(?:answer|submit|save|record|select)|(?:answer|saveanswer|submitanswer)[^?#]*)/i, event: 'question_answered' },
    { name: 'question',    re: /(quest\/(?:detail|view)|question\/(?:detail|view)|questionview)/i, event: 'question_viewed' },
    { name: 'unitTree',    re: /(unit\/tree|unit\/list|chapter\/list|book\/unit|book\/chapter|catalog)/i, event: 'unit_tree_loaded' },
    { name: 'product',     re: /(product\/list|home\/product|student\/index)/i, event: 'product_list_loaded' },
    { name: 'scoreboard',  re: /(score\/board|scoreboard|unitScore|unitscore|progress\/overview)/i, event: 'scoreboard_loaded' },
    { name: 'task',        re: /(mission|task|assignment|homework)/i, event: 'task_list_sync' },
    { name: 'savalog',     re: /(savalog|save[-_]?log|event[-_]?log)/i, event: 'log_saved' }
  ];

  function computeEvaluation(moduleName, accuracy, scoreAbstract) {
    if (scoreAbstract && typeof scoreAbstract === 'string' && scoreAbstract.trim()) {
      return scoreAbstract.trim();
    }
    const acc = typeof accuracy === 'number' && Number.isFinite(accuracy) ? accuracy : null;
    if (acc === null) return null;
    if (moduleName === 'training') {
      if (acc >= 0.85) return '最强王者';
      if (acc >= 0.70) return '黄金';
      if (acc >= 0.50) return '白银';
      if (acc > 0) return '青铜';
      return '闯关失败';
    }
    if (moduleName === 'sync_training') {
      if (acc >= 0.95) return '状元';
      if (acc >= 0.85) return '榜眼';
      if (acc >= 0.75) return '探花';
      if (acc >= 0.60) return '举人';
      if (acc >= 0.40) return '秀才';
      return '闯关失败';
    }
    if (acc >= 0.95) return '清华北大';
    if (acc >= 0.85) return '重点大学';
    if (acc >= 0.75) return '一本大学';
    if (acc >= 0.60) return '二本大学';
    if (acc >= 0.40) return '三本大学';
    return '榜上无名';
  }

  function formatDateYMD(val) {
    if (!val) return null;
    if (typeof val === 'string' && /^\d{4}[/-]\d{1,2}[/-]\d{1,2}/.test(val.trim())) {
      const m = val.trim().match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
      return `${m[1]}/${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}`;
    }
    const num = Number(val);
    const dt = Number.isFinite(num) && num > 1e9 ? new Date(num > 1e12 ? num : num * 1000) : new Date(val);
    if (Number.isNaN(dt.getTime())) return null;
    return `${dt.getFullYear()}/${String(dt.getMonth() + 1).padStart(2, '0')}/${String(dt.getDate()).padStart(2, '0')}`;
  }

  function inferVideoCategory(url, sources) {
    const text = [
      url,
      valueAcrossSources(sources, ['videoCategory', 'video_category', 'videoType', 'video_type', 'title', 'videoTitle', 'name', 'typeName'])
    ].filter(Boolean).join(' ').toLowerCase();
    if (/(?:解题思路|thinking|idea|hint)/i.test(text)) return 'solution_thinking';
    if (/(?:习题讲解|exercise|question.*explain|讲题)/i.test(text)) return 'exercise_explanation';
    if (/(?:解析辅导|viewparsing|parsing|tutoring|辅导)/i.test(text)) return 'parsing_tutoring';
    return 'classroom_video';
  }

  function match(url) {
    for (const p of PATTERNS) {
      if (p.re.test(url)) return p.event;
    }
    return null;
  }

  function safeParse(s) {
    if (!s) return null;
    if (typeof s === 'object') return s;
    try { return JSON.parse(s); } catch {
      try {
        const params = new URLSearchParams(String(s));
        const parsed = {};
        for (const [key, value] of params.entries()) parsed[key] = value;
        return Object.keys(parsed).length ? parsed : null;
      } catch { return null; }
    }
  }

  function responseWrapper(value) {
    let current = value;
    for (let i = 0; i < 4; i++) {
      if (!current || typeof current !== 'object' || Array.isArray(current)) break;
      const nested = current.wrapper || current.data || current.result || current.body;
      if (!nested || nested === current) break;
      current = nested;
    }
    return current;
  }

  function firstValue(source, names) {
    if (!source || typeof source !== 'object') return undefined;
    for (const name of names) {
      if (source[name] !== undefined && source[name] !== null) return source[name];
    }
    return undefined;
  }

  function firstArray(...values) {
    return values.find(value => Array.isArray(value)) || [];
  }

  function asAnswerList(value) {
    if (Array.isArray(value)) return value;
    if (value === undefined || value === null || value === '') return [];
    return [value];
  }

  function studentId(value) {
    if (value == null) return null;
    const id = String(value).trim();
    // Student accounts on this platform are numeric and at least eight digits.
    // Rejecting short internal resource IDs prevents them from overwriting the
    // logged-in student's identity on an unrelated API response.
    return /^\d{8,}$/.test(id) ? id : null;
  }

  // Keep a compact, useful response trace with each normalized event. This
  // makes endpoint changes diagnosable without persisting full request or
  // response bodies (which may contain answer text or unrelated account data).
  function responseSummary(value) {
    const source = responseWrapper(value);
    if (source == null) return null;
    const summary = {};
    if (Array.isArray(source)) summary.item_count = source.length;
    const keys = [
      'score', 'totalScore', 'totalNum', 'total_num', 'rightNum', 'right_num',
      'wrongNum', 'wrong_num', 'accuracy', 'rightRate', 'useTime', 'duration',
      'duration_ms', 'watchTime', 'watch_time', 'videoId', 'video_id',
      'questionId', 'question_id', 'challengeId', 'challenge_id', 'subjectId',
      'subject_id', 'unitId', 'unit_id', 'count', 'total'
    ];
    for (const key of keys) {
      if (source && typeof source === 'object' && source[key] !== undefined && source[key] !== null) {
        const valueForSummary = source[key];
        if (typeof valueForSummary === 'string' || typeof valueForSummary === 'number' || typeof valueForSummary === 'boolean') {
          summary[key] = valueForSummary;
        }
      }
    }
    return Object.keys(summary).length ? summary : null;
  }

  function hasValue(source, names) {
    return firstValue(source, names) !== undefined;
  }

  function arraysFrom(source, names) {
    if (!source || typeof source !== 'object') return [];
    return names.map(name => source[name]).filter(Array.isArray);
  }

  function looksLikeQuestion(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    return hasValue(value, [
      'queId', 'questionId', 'question_id', 'wrappedQID', 'wrapped_qid',
      'wrappedQuestionId', 'questionTeamId', 'questionTeamID', 'questionContent', 'content', 'answers', 'options',
      'optionList', 'solutions', 'qTags'
    ]);
  }

  function questionArray(...values) {
    for (const value of values) {
      if (!Array.isArray(value)) continue;
      if (value.length === 0 || value.some(looksLikeQuestion)) return value;
    }
    return [];
  }

  function questionArrays(source) {
    return arraysFrom(source, [
      'questionList', 'question_list', 'questions', 'questionResultSet',
      'question_result_set', 'questionResults', 'question_results',
      'resultList', 'result_list', 'quests', 'items', 'records'
    ]);
  }

  function looksLikeQuestionSet(source, rawResponse) {
    const arrays = [
      ...questionArrays(source),
      ...(Array.isArray(rawResponse) ? [rawResponse] : [])
    ];
    return arrays.some(items => items.some(looksLikeQuestion));
  }

  function assessmentSource(source) {
    if (!source || typeof source !== 'object') return {};
    if (Array.isArray(source)) {
      return source.find(item => item && typeof item === 'object' && hasValue(item, [
        'score', 'totalScore', 'scoreValue', 'scoreAbstract', 'rightNum',
        'right_num', 'rightQuenum', 'totalNum', 'total_num', 'totalQuenum',
        'questionResultSet', 'question_result_set'
      ])) || source[0] || {};
    }
    if (hasValue(source, [
      'score', 'totalScore', 'scoreValue', 'scoreAbstract', 'rightNum',
      'right_num', 'rightQuenum', 'totalNum', 'total_num', 'totalQuenum',
      'questionResultSet', 'question_result_set', 'practice_num', 'right_rate',
      'continuous_right', 'challengelevel', 'practice_time'
    ])) return source;

    const records = [
      ...arraysFrom(source, ['record', 'records', 'list', 'items', 'rows'])
    ].flat();
    return records.find(item => item && typeof item === 'object' && hasValue(item, [
      'score', 'totalScore', 'scoreValue', 'scoreAbstract', 'rightNum',
      'right_num', 'rightQuenum', 'totalNum', 'total_num', 'totalQuenum',
      'questionResultSet', 'question_result_set'
    ])) || source;
  }

  function looksLikeAssessment(source, request) {
    const candidate = assessmentSource(source);
    return hasValue(candidate, [
      'score', 'totalScore', 'scoreValue', 'scoreAbstract', 'rightNum',
      'right_num', 'rightQuenum', 'totalNum', 'total_num', 'totalQuenum',
      'questionResultSet', 'question_result_set', 'practice_num', 'right_rate',
      'continuous_right', 'challengelevel', 'practice_time'
    ]) || hasValue(request, [
      'score', 'totalScore', 'rightNum', 'right_num', 'rightQuenum',
      'totalNum', 'total_num', 'totalQuenum', 'practice_num', 'right_rate',
      'continuous_right', 'challengelevel', 'practice_time'
    ]);
  }

  function looksLikeScoreboard(source) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return false;
    const info = source.productInfo;
    return !!(info && typeof info === 'object' && (
      Array.isArray(info.scores) || Array.isArray(source.xUnitScoreDTOs)
    ));
  }

  function productRows(source) {
    if (!source || typeof source !== 'object') return [];
    return [source.product, source.synProduct, source.products, source.productList]
      .filter(Array.isArray).flat().filter(row => row && typeof row === 'object');
  }

  function looksLikeProductList(source) {
    return productRows(source).length > 0;
  }

  function valueAcrossSources(sources, names) {
    for (const source of sources) {
      const value = firstValue(source, names);
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return undefined;
  }

  function inferModule(url, request, response, context) {
    const explicit = valueAcrossSources([response, request], [
      'module', 'moduleName', 'trainingModule', 'training_type', 'trainingType'
    ]);
    const requestKeys = request && typeof request === 'object' ? Object.keys(request).join(' ') : '';
    const routeText = [url, explicit].filter(value => value != null).join(' ').toLowerCase();
    // Endpoint names and the active tab are more reliable than generic score
    // fields such as practice_num, which can also appear in intelligent
    // training responses.
    if (/(?:sqtraining|summer[_-]?training|summer)/i.test(routeText)) return 'summer_training';
    if (/(?:zntraining|intelligent[_-]?training)/i.test(routeText)) return 'intelligent_training';
    if (/(?:qjtraining|strong[_-]?foundation|intensive|qiangji)/i.test(routeText)) return 'training';
    if (/(?:sync[_-]?training|tongbu)/i.test(routeText)) return 'sync_training';
    if (context && context.module) return context.module;
    if (response && Array.isArray(response.product) && response.product.length) return 'intelligent_training';
    if (response && Array.isArray(response.synProduct) && response.synProduct.length && !response.product) return 'sync_training';
    const responseText = response && typeof response === 'object' ? JSON.stringify(response) : '';
    const text = [url, explicit, requestKeys, responseText].filter(value => value != null).join(' ').toLowerCase();
    if (/(?:\u6691\u671f|\u6691\u5047)/i.test(text)) return 'summer_training';
    if (/(?:\u667a\u80fd\u8bad\u7ec3)/i.test(text)) return 'intelligent_training';
    if (/(?:\u540c\u6b65\u8bad\u7ec3)/i.test(text)) return 'sync_training';
    if (/(?:\u5f3a\u57fa|\u4e13\u9879\u8bad\u7ec3)/i.test(text)) return 'training';
    if (/(?:sqtraining|summer[_-]?training|summer|暑期)/i.test(text)) return 'summer_training';
    if (/(?:qjtraining|strong[_-]?foundation|intensive|qiangji|强基|专项|challengelevel|continuous_right|right_rate|practice_num)/i.test(text)) return 'training';
    if (/(?:sync[_-]?training|tongbu|同步)/i.test(text)) return 'sync_training';
    if (/(?:zntraining|intelligent[_-]?training|智能训练)/i.test(text)) return 'intelligent_training';
    if (/(?:dolevel|wrong_num|right_num)/i.test(text)) return 'intelligent_training';
    return context.module || null;
  }

  function inferSubjectId(url, sources, context) {
    const raw = valueAcrossSources(sources, [
      'subjectId', 'subject_id', 'subjectID', 'subId', 'sub_id',
      'subjectCode', 'subject_code', 'subject', 'subjectName', 'subject_name'
    ]);
    const rawText = raw == null ? '' : String(raw);
    const direct = rawText.match(/(?:^|[^0-9])(0[1-9][0-9])(?:[^0-9]|$)/);
    if (direct) return direct[1];
    const normalizedName = rawText.trim().toLowerCase();
    const nameAliases = {
      '语文': '010', 'chinese': '010',
      '数学': '020', 'math': '020', 'mathematics': '020',
      '英语': '030', 'english': '030',
      '科学': '040', 'science': '040',
      '物理': '050', 'physics': '050',
      '化学': '060', 'chemistry': '060',
      '生物': '070', 'biology': '070',
      '地理': '080', 'geography': '080',
      '政治': '090', 'politics': '090',
      '历史': '100', 'history': '100'
    };
    if (nameAliases[normalizedName]) return nameAliases[normalizedName];

    const bookOrUnit = valueAcrossSources(sources, [
      'bookId', 'book_id', 'bookID', 'unitId', 'unit_id', 'challengeId', 'challenge_id'
    ]);
    const idPrefix = String(bookOrUnit == null ? '' : bookOrUnit).match(/^(0[1-9][0-9])/);
    if (idPrefix) return idPrefix[1];

    const urlText = String(url || '');
    const queryOrPath = urlText.match(/(?:subject(?:Id|_id)?|sub(?:ject)?[_-]?id)[=/_-]?(0[1-9][0-9])(?:[^0-9]|$)/i) ||
      urlText.match(/\/(0[1-9][0-9])(?:\/|$)/);
    return (queryOrPath && queryOrPath[1]) || context.subject_id || null;
  }

  function inferSubjectName(sources, subjectId, context) {
    const value = valueAcrossSources(sources, ['subjectName', 'subject_name', 'subject_name_cn', 'courseName', 'course_name']);
    if (value && typeof value === 'object') return value.name || value.label || value.title || null;
    if (value != null && String(value).trim() && !/^\d+$/.test(String(value).trim())) {
      const text = String(value).trim();
      const stripped = text
        .replace(/^(?:\u667a\u80fd|\u540c\u6b65\u8bad\u7ec3|\u6691\u671f|\u6691\u5047|\u5f3a\u57fa\u8bad\u7ec3|\u4e13\u9879\u8bad\u7ec3)\s*/u, '')
        .replace(/^(?:intelligent|summer|strong\s+foundation|sync(?:hronous)?)(?:\s+training)?\s+/i, '');
      const aliases = {
        '\u8bed\u6587': 'Chinese', chinese: 'Chinese',
        '\u6570\u5b66': 'Mathematics', math: 'Mathematics', mathematics: 'Mathematics',
        '\u82f1\u8bed': 'English', english: 'English',
        '\u79d1\u5b66': 'Science', science: 'Science',
        '\u7269\u7406': 'Physics', physics: 'Physics',
        '\u5316\u5b66': 'Chemistry', chemistry: 'Chemistry',
        '\u751f\u7269': 'Biology', biology: 'Biology',
        '\u5730\u7406': 'Geography', geography: 'Geography',
        '\u653f\u6cbb': 'Politics', politics: 'Politics',
        '\u5386\u53f2': 'History', history: 'History'
      };
      return aliases[stripped.toLowerCase()] || stripped;
    }
    return context.subject_name || (subjectId && SUBJECT_MAP[subjectId]) || null;
  }

  function moduleFromSubjectName(value) {
    const text = String(value == null ? '' : value).trim().toLowerCase();
    if (/(?:\u667a\u80fd|intelligent)/i.test(text)) return 'intelligent_training';
    if (/(?:\u540c\u6b65\u8bad\u7ec3|sync(?:hronous)?)/i.test(text)) return 'sync_training';
    if (/(?:\u6691\u671f|\u6691\u5047|summer)/i.test(text)) return 'summer_training';
    if (/(?:\u5f3a\u57fa|\u4e13\u9879|strong\s+foundation|intensive)/i.test(text)) return 'training';
    return null;
  }

  function numericValue(value) {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function normalizeRate(value) {
    if (typeof value === 'string' && /%\s*$/.test(value.trim())) {
      value = value.trim().replace(/%\s*$/, '');
    }
    const number = numericValue(value);
    if (number === null) return null;
    return number > 1 && number <= 100 ? number / 100 : number;
  }

  function durationMilliseconds(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (value == null || value === '') return null;
    const text = String(value).trim();
    const clock = text.match(/^(\d+):(\d{1,2}):(\d{1,2})$/);
    if (clock) return ((Number(clock[1]) * 60 + Number(clock[2])) * 60 + Number(clock[3])) * 1000;
    const number = numericValue(text);
    return number === null ? null : number;
  }

  function normalizeBoolean(value) {
    if (value === true || value === 1) return true;
    if (value === false || value === 0) return false;
    if (value == null || value === '') return null;
    const text = String(value).trim().toLowerCase();
    if (['1', 'true', 'yes', 'y', 'correct', 'right'].includes(text)) return true;
    if (['0', 'false', 'no', 'n', 'incorrect', 'wrong'].includes(text)) return false;
    return null;
  }

  function buildEvent(url, method, requestBody, responseText, status) {
    let eventType = match(url);
    if (status < 200 || status >= 300) return null;

    const user = (typeof window !== 'undefined' && window.PAGEUSER) ? window.PAGEUSER : {};
    const resp = safeParse(responseText);
    const req = safeParse(requestBody);
    const wrapper = responseWrapper(resp);

    // Endpoint names are not stable across the site's old and new bundles.
    // Fall back to the response shape so a renamed score/paper endpoint is
    // still captured.  Prefer paper data over score metadata when both are
    // present (detailAnswers responses commonly include a score summary).
    const hasQuestionSet = looksLikeQuestionSet(wrapper, resp);
    const hasAssessment = looksLikeAssessment(wrapper, req);
    const hasScoreboard = looksLikeScoreboard(wrapper);
    const hasProductList = looksLikeProductList(wrapper);
    if (!eventType) {
      if (hasQuestionSet) eventType = 'question_set_loaded';
      else if (hasProductList) eventType = 'product_list_loaded';
      else if (hasScoreboard) eventType = 'scoreboard_loaded';
      else if (hasAssessment) eventType = 'assessment_graded';
    } else if (eventType === 'question_set_loaded' && !hasQuestionSet && hasAssessment) {
      eventType = 'assessment_graded';
    } else if (eventType === 'assessment_graded' && hasScoreboard && !hasAssessment) {
      eventType = 'scoreboard_loaded';
    } else if (eventType === 'question_answered' && hasAssessment) {
      eventType = 'assessment_graded';
    }
    if (!eventType) return null;

    // Some submit endpoints are shared by per-question and whole-paper
    // requests.  Score/result fields identify the latter reliably.
    const responseForShape = Array.isArray(wrapper)
      ? (wrapper.find(item => item && typeof item === 'object') || {})
      : (wrapper && typeof wrapper === 'object' ? wrapper : {});
    const hasAssessmentResult = hasAssessment;
    if (eventType === 'question_answered' && hasAssessmentResult) eventType = 'assessment_graded';

    // Dynamically discover and update active student identity
    const detectedId = studentId(responseForShape.userId || responseForShape.account || responseForShape.studentAccount || responseForShape.studentId) ||
      studentId(req && (req.account || req.userId || req.studentId)) || studentId(user.account);
    const isIdentityResponse = eventType === 'student_login' || /(?:security\/login|member\/student\/getInfo)/i.test(String(url || ''));
    const detectedName = (responseForShape.name || responseForShape.userName || responseForShape.studentName) ||
      (req && (req.userName || req.studentName || req.name)) || user.userName || null;
    if (typeof window !== 'undefined' && detectedId && isIdentityResponse) {
      window.PAGEUSER = window.PAGEUSER || {};
      window.PAGEUSER.account = detectedId;
      if (detectedName) window.PAGEUSER.userName = detectedName;
      const identityId = responseForShape.identityId || responseForShape.identity_id || req && (req.identityId || req.identity_id);
      if (identityId != null) window.PAGEUSER.identityId = identityId;
      if (wrapper && wrapper.teamId) window.PAGEUSER.teamId = wrapper.teamId;
      if (wrapper && wrapper.teamName) window.PAGEUSER.teamName = wrapper.teamName;
    }

    const uuid = (typeof crypto !== 'undefined' && crypto.randomUUID) 
      ? crypto.randomUUID() 
      : require('crypto').randomUUID();

    const base = {
      event_id: uuid,
      user_id: detectedId,
      user_name: detectedName,
      identity_id: user.identityId || user.identity_id || null,
      identity: user.identityId || user.identity_id || null,
      team_id: (wrapper && wrapper.teamId) || user.teamId || null,
      team_name: (wrapper && wrapper.teamName) || user.teamName || null,
      event_type: eventType,
      occurred_at: new Date().toISOString(),
      url: url,
      api_url: url,
      method: method,
      response_summary: responseSummary(resp),
      client_version: '1.0.0',
      mapping_version: 1
    };

    // Attach module/subject/mode context if available on window
    const ctx = (typeof window !== 'undefined' && window.__zyxContext) ? window.__zyxContext : {};
    // main.js resets this context on every navigation, so it represents the
    // active route rather than a previous training section. Login events may
    // therefore inherit the current English/intelligent-training selection.
    const metadataContext = ctx;
    const contextSource = assessmentSource(wrapper);
    const contextSources = [contextSource, wrapper, responseForShape, wrapper && wrapper.productInfo, req];
    const metadataSources = eventType === 'student_login'
      ? [metadataContext, ...contextSources]
      : contextSources;
    const subjectId = inferSubjectId(url, metadataSources, metadataContext);
    const subjectName = inferSubjectName(metadataSources, subjectId, metadataContext);

    Object.assign(base, {
      module: inferModule(url, req, contextSource, metadataContext),
      mode: metadataContext.mode || 'autonomous',
      subject_id: subjectId,
      subject_name: subjectName,
      book_id: valueAcrossSources(metadataSources, ['bookId', 'book_id', 'bookID']) || metadataContext.book_id || null,
      book_name: valueAcrossSources(metadataSources, ['bookName', 'book_name', 'bookTitle']) || metadataContext.book_name || null,
      unit_id: valueAcrossSources(metadataSources, ['unitId', 'unit_id']) || metadataContext.unit_id || null,
      challenge_id: valueAcrossSources(metadataSources, ['challengeId', 'challenge_id', 'diacrisisId', 'diacrisis_id']) || metadataContext.challenge_id || null,
      task_id: valueAcrossSources(metadataSources, ['taskId', 'task_id', 'missionId', 'mission_id']) || metadataContext.task_id || null
    });

    // --- product_list_loaded ---
    // The home page exposes the complete catalog in `product` and
    // `synProduct`; their subjectName values carry the module prefix (for
    // example 智能数学 or 同步训练数学). Preserve that mapping instead of
    // collapsing the response to one generic subject.
    if (eventType === 'product_list_loaded' && wrapper) {
      const rows = productRows(wrapper);
      base.products = rows.map(row => {
        const rowSubjectId = row.subjectId || row.subject_id || inferSubjectId('', [row], metadataContext);
        const rowModule = moduleFromSubjectName(row.subjectName) ||
          moduleFromSubjectName(row.bookName) || (Number(row.appType) === 2 ? 'sync_training' : base.module || null);
        const expireDate = formatDateYMD(row.expireTime || row.expireDate || row.endTime || row.dueDate || row.validDate);
        const isTrial = Boolean(row.isTrial || row.trial || row.tryStatus === 1 || row.buyStatus === 0 || /试用/.test(String(row.statusText || row.stateName || '')));
        const isExpired = Boolean(row.expired || row.isExpired || (expireDate && new Date(expireDate) < new Date()));
        let subjectStatus = row.statusText || row.stateName || null;
        if (!subjectStatus) {
          if (isExpired) subjectStatus = isTrial ? '试用到期' : '购买到期';
          else if (isTrial) subjectStatus = '试用中';
          else if (expireDate) subjectStatus = `开通中（到期日：${expireDate}）`;
          else subjectStatus = '开通中';
        }
        return {
          module: rowModule,
          subject_id: rowSubjectId || null,
          subject_name: inferSubjectName([row], rowSubjectId, metadataContext),
          subject_label: row.subjectName || row.subject_name || inferSubjectName([row], rowSubjectId, metadataContext),
          subject_status: subjectStatus,
          is_trial: isTrial,
          expire_date: expireDate,
          book_id: row.bookId || row.book_id || null,
          book_name: row.bookName || row.book_name || null,
          app_type: row.appType || null,
          has_diagnosed: row.hasDiagnosed == null ? null : Boolean(row.hasDiagnosed),
          last_score: row.lastPrcScore == null ? null : row.lastPrcScore,
          last_lesson_time: row.lastPrcLessionTime || null
        };
      });
      base.product_count = base.products.length;
      base.available_modules = [...new Set(base.products.map(row => row.module).filter(Boolean))];
      base.available_subjects = [...new Set(base.products.map(row => row.subject_id).filter(Boolean))];
      if (base.available_modules.length === 1) base.module = base.available_modules[0];
      if (base.available_subjects.length === 1) {
        base.subject_id = base.available_subjects[0];
        base.subject_name = base.products.find(row => row.subject_id === base.subject_id).subject_name;
      }
    }

    // --- scoreboard_loaded ---
    if (eventType === 'scoreboard_loaded' && wrapper) {
      const info = wrapper.productInfo || {};
      base.book_id = info.bookId || base.book_id;
      base.book_name = info.bookName || base.book_name;
      base.score_progress = {
        completed_times: wrapper.cTimes == null ? null : wrapper.cTimes,
        rate: normalizeRate(wrapper.rate),
        time_ms: durationMilliseconds(wrapper.cTime),
        average_time_ms: durationMilliseconds(wrapper.avgCTime)
      };
      base.score_options = (Array.isArray(info.scores) ? info.scores : []).map(row => ({
        score: row.score,
        score_abstract: row.scoreAbstract || null,
        challenge_times: row.challengeTimes == null ? null : row.challengeTimes,
        accuracy: normalizeRate(row.accuracy),
        average_duration_ms: durationMilliseconds(row.averageDuration),
        right_num: row.rightQueNum == null ? null : row.rightQueNum,
        total_num: row.totalQueNum == null ? null : row.totalQueNum
      }));
      base.unit_scores = (Array.isArray(wrapper.xUnitScoreDTOs) ? wrapper.xUnitScoreDTOs : []).map(group => ({
        parent_unit_id: group.punitId || null,
        parent_unit_name: group.punitName || null,
        units: (Array.isArray(group.unitScoreDTOs) ? group.unitScoreDTOs : []).map(row => ({
          unit_id: row.unitId || null,
          unit_name: row.unitName || null,
          score_num: row.scoreNum || [],
          last_score: row.lastScore == null ? null : row.lastScore,
          description: row.desc || null,
          unlocked: row.unlock == null ? null : Boolean(row.unlock),
          chapter_review: row.chapterReview == null ? null : row.chapterReview
        }))
      }));
      base.score_option_count = base.score_options.length;
      base.unit_group_count = base.unit_scores.length;
    }

    // --- assessment_graded ---
    if (eventType === 'assessment_graded' && wrapper) {
      const result = assessmentSource(wrapper);
      const scoreSources = [result, req];
      base.score = valueAcrossSources(scoreSources, ['score', 'totalScore', 'scoreValue']);
      base.total_num = valueAcrossSources(scoreSources, ['totalNum', 'total_num', 'total', 'questionNum', 'totalQuenum', 'practice_num']);
      base.right_num = valueAcrossSources(scoreSources, ['rightNum', 'right_num', 'correctNum', 'correct_num', 'rightQuenum']);
      base.wrong_num = valueAcrossSources(scoreSources, ['wrongNum', 'wrong_num', 'incorrectNum', 'incorrect_num']);
      base.accuracy = normalizeRate(valueAcrossSources(scoreSources, ['accuracy', 'rightRate', 'right_rate']));
      const totalNumber = numericValue(base.total_num);
      if (base.right_num == null && totalNumber != null && base.accuracy != null) {
        base.right_num = Math.round(totalNumber * base.accuracy);
      }
      if (base.wrong_num == null && totalNumber != null && base.right_num != null) {
        base.wrong_num = Math.max(0, totalNumber - Number(base.right_num));
      }
      if (base.accuracy == null && totalNumber > 0 && base.right_num != null) {
        base.accuracy = Number(base.right_num || 0) / totalNumber;
      }
      base.use_time_ms = durationMilliseconds(valueAcrossSources(scoreSources, ['useTime', 'use_time_ms', 'duration', 'duration_ms', 'practice_time']));
      base.challenge_id = valueAcrossSources(scoreSources, ['challengeId', 'challenge_id', 'diacrisisId']) || base.challenge_id;
      base.unit_id = valueAcrossSources(scoreSources, ['unitId', 'unit_id']) || base.unit_id;
      base.unit_name = valueAcrossSources(scoreSources, ['unitName', 'unit_name', 'chapterName', 'chapter_name']) || metadataContext.unit_name || null;
      base.mission_id = valueAcrossSources(scoreSources, ['missionId', 'mission_id', 'taskId', 'task_id']) || null;
      base.score_abstract = valueAcrossSources(scoreSources, ['scoreAbstract', 'score_abstract', 'evaluation', 'levelName']) || null;
      base.evaluation = computeEvaluation(base.module, base.accuracy, base.score_abstract);
      const knowledgeStr = valueAcrossSources(scoreSources, ['knowledge', 'knowledgeName', 'knowledge_name', 'knowledge_point']);
      base.knowledge_points = knowledgeStr
        ? String(knowledgeStr).split(/[,，、;；]/).map(s => s.trim()).filter(Boolean)
        : [];
      base.hint_watch_count = numericValue(valueAcrossSources(scoreSources, ['hint_watch_count', 'hintWatchCount'])) ?? 0;
      base.hint_watch_duration_ms = durationMilliseconds(valueAcrossSources(scoreSources, ['hint_watch_duration_ms', 'hintWatchDuration'])) ?? 0;
      base.hint_watch_completed = normalizeBoolean(valueAcrossSources(scoreSources, ['hint_watch_completed', 'hintWatchCompleted']));
      const engMem = valueAcrossSources(scoreSources, ['english_memory_type', 'memoryType', 'wordTestType', 'testTypeName']);
      if (engMem) base.english_memory_type = String(engMem);

      // Mode detection: missionId present → task mode
      if (base.mission_id) base.mode = 'task';

      const results = questionArray(
        result.questionResultSet, result.question_result_set, result.questionResults,
        result.question_results, result.resultList, result.result_list,
        result.questions, result.questionList, result.answers, result.answerList,
        result.records, req && req.questionResultSet, req && req.questionResults,
        req && req.question_results, req && req.answers, req && req.answerList
      );
      base.per_question = results.filter(q => q && typeof q === 'object').map(q => ({
        question_id: q.questionTeamId || q.questionTeamID || q.question_id || q.questionId || q.queId || q.id,
        question_content: q.questionContent || q.question_content || q.content || q.content_html || q.title || q.stem || q.questionTitle || null,
        wrapped_qid: q.wrappedQID || q.wrapped_qid || q.wrappedQuestionId,
        is_correct: normalizeBoolean(firstValue(q, ['questionResult', 'is_correct', 'isCorrect', 'result', 'isRight', 'is_right', 'correct'])),
        time_ms: q.questionAnswerTime || q.question_answer_time || q.time_on_question_ms || q.time_ms || q.useTime
      }));
    }

    // --- question_set_loaded ---
    if (eventType === 'question_set_loaded' && wrapper) {
      base.challenge_id = firstValue(wrapper, ['challengeId', 'challenge_id', 'diacrisisId', 'diacrisis_id']) || base.challenge_id;
      base.unit_id = firstValue(wrapper, ['unitId', 'unit_id']) || base.unit_id;
      base.book_id = firstValue(wrapper, ['bookId', 'book_id', 'bookID']) || base.book_id;
      const questions = questionArray(
        Array.isArray(wrapper) ? wrapper : null,
        wrapper.quests, wrapper.questions, wrapper.questionList, wrapper.question_list,
        wrapper.questionResults, wrapper.question_results, wrapper.resultList, wrapper.result_list,
        wrapper.records, wrapper.list, wrapper.items,
        resp && resp.quests, resp && resp.questions, resp && resp.questionList,
        req && req.quests, req && req.questions, req && req.questionList,
        req && req.questionResultSet
      );
      base.questions = questions.filter(q => q && typeof q === 'object').map(q => ({
        que_id: q.queId || q.questionId || q.question_id || q.questionTeamId || q.questionTeamID,
        wrapped_qid: q.wrappedQID || q.wrapped_qid || q.wrappedQuestionId,
        type: q.type || q.questionType,
        content_html: q.content || q.questionContent || q.content_html || q.title,
        knowledge_tags: asAnswerList(q.qTags || q.knowledgeTags || q.knowledge_tags).map(t => typeof t === 'object'
          ? ({ tag_id: t.tId || t.id || t.tag_id, name: t.tName || t.name || t.label })
          : ({ tag_id: null, name: t })),
        video_file_key: q.solutions && q.solutions[0] ? (q.solutions[0].fileKey || q.solutions[0].file_key) : (q.videoFileKey || q.video_file_key || null),
        answers: (q.answers || q.options || q.optionList || q.answerList || []).filter(Boolean).map(a => ({
          id: a.answerId || a.id || a.answer_id,
          content: a.answerContent || a.answer_content || a.content || a.text,
          correct: a.iscorrect || a.isCorrect || a.correct || a.is_correct
        }))
      }));
    }

    if (eventType === 'question_answered') {
      const question = firstValue(wrapper, ['question', 'questionInfo']) || wrapper;
      base.question_id = firstValue(question, ['questionId', 'question_id', 'queId', 'que_id', 'questionTeamId', 'questionTeamID', 'wrappedQID', 'wrapped_qid']) ||
        firstValue(req, ['questionId', 'question_id', 'queId', 'que_id', 'questionTeamId', 'questionTeamID', 'wrappedQID', 'wrapped_qid']);
      base.question_content = firstValue(question, ['content', 'questionContent', 'content_html']) ||
        firstValue(req, ['content', 'questionContent', 'content_html', 'question_content']);
      base.user_answer = asAnswerList(firstValue(wrapper, ['userAnswer', 'user_answer', 'answer', 'answerId', 'answer_id', 'selectedAnswer', 'selected_answer']) ?? firstValue(req, ['userAnswer', 'user_answer', 'answer', 'answerId', 'answer_id']));
      base.correct_answer = asAnswerList(firstValue(wrapper, ['correctAnswer', 'correct_answer', 'rightAnswer', 'right_answer']) ?? firstValue(req, ['correctAnswer', 'correct_answer', 'rightAnswer', 'right_answer']));
      base.is_correct = normalizeBoolean(firstValue(wrapper, ['isCorrect', 'is_correct', 'correct', 'questionResult', 'result']) ?? firstValue(req, ['isCorrect', 'is_correct', 'correct', 'questionResult', 'result']));
      base.time_on_question_ms = durationMilliseconds(firstValue(wrapper, ['timeOnQuestion', 'time_on_question_ms', 'answerTime', 'answer_time', 'questionAnswerTime', 'question_answer_time']) ?? firstValue(req, ['timeOnQuestion', 'time_on_question_ms', 'answerTime', 'answer_time', 'questionAnswerTime', 'question_answer_time']));
      base.challenge_id = firstValue(wrapper, ['challengeId', 'challenge_id']) || base.challenge_id;
      base.book_id = firstValue(question, ['bookId', 'book_id', 'bookID']) || firstValue(req, ['bookId', 'book_id', 'bookID']) || base.book_id;
      base.unit_id = firstValue(question, ['unitId', 'unit_id']) || firstValue(req, ['unitId', 'unit_id']) || base.unit_id;
      base.task_id = firstValue(question, ['taskId', 'task_id', 'missionId', 'mission_id']) || firstValue(req, ['taskId', 'task_id', 'missionId', 'mission_id']) || base.task_id;
      base.answer_source = firstValue(wrapper, ['answerSource', 'answer_source', 'source']) || firstValue(req, ['answerSource', 'answer_source', 'source']) || 'network';
      base.answers = (firstValue(question, ['answers', 'options', 'optionList', 'answerList']) || []).filter(Boolean).map(answer => ({
        id: answer.answerId || answer.id || answer.answer_id || answer.value,
        content: answer.answerContent || answer.answer_content || answer.content || answer.text,
        correct: answer.iscorrect || answer.isCorrect || answer.correct || answer.is_correct
      }));
    }

    if (eventType === 'explain_requested') {
      base.source = firstValue(wrapper, ['source', 'from', 'entry']) || firstValue(req, ['source', 'from', 'entry']) || 'network';
      base.question_id = firstValue(wrapper, ['questionId', 'question_id', 'queId', 'que_id']) || firstValue(req, ['questionId', 'question_id', 'queId', 'que_id']);
      base.question_content = firstValue(wrapper, ['questionContent', 'question_content', 'content']) || firstValue(req, ['questionContent', 'question_content', 'content']);
      base.user_answer = asAnswerList(firstValue(wrapper, ['userAnswer', 'user_answer', 'answer']) || firstValue(req, ['userAnswer', 'user_answer', 'answer']));
    }

    if (eventType === 'video_play' || eventType === 'video_pause' || eventType === 'video_complete') {
      base.video_title = firstValue(wrapper, ['videoTitle', 'video_title', 'title', 'name']) || firstValue(req, ['videoTitle', 'video_title', 'title', 'name']);
      base.video_category = inferVideoCategory(url, [wrapper, req]);
      base.unit_name = firstValue(wrapper, ['unitName', 'unit_name', 'chapterName', 'chapter_name']) || firstValue(req, ['unitName', 'unit_name', 'chapterName', 'chapter_name']) || metadataContext.unit_name || null;
      base.knowledge_point = firstValue(wrapper, ['knowledge', 'knowledgeName', 'knowledge_point']) || firstValue(req, ['knowledge', 'knowledgeName', 'knowledge_point']);
      base.duration_s = firstValue(wrapper, ['duration', 'duration_s', 'videoDuration', 'video_duration']);
      base.play_position_s = firstValue(wrapper, ['position', 'position_s', 'playPosition', 'play_position_s']);
      base.watched_duration_ms = firstValue(wrapper, ['watchedDuration', 'watched_duration_ms', 'watchTime', 'watch_time']);
      base.is_completed = eventType === 'video_complete' || firstValue(wrapper, ['completed', 'isCompleted', 'is_completed']) === true || firstValue(req, ['completed', 'isCompleted', 'is_completed']) === true;
      base.feedback = firstValue(wrapper, ['feedback', 'understood']) || firstValue(req, ['feedback', 'understood']) || null;
    }

    if (eventType === 'explanation_viewed') {
      base.video_category = 'parsing_tutoring';
      base.unit_name = firstValue(wrapper, ['unitName', 'unit_name', 'chapterName', 'chapter_name']) || metadataContext.unit_name || null;
      base.knowledge_point = firstValue(wrapper, ['knowledge', 'knowledgeName', 'knowledge_point']) || firstValue(req, ['knowledge', 'knowledgeName', 'knowledge_point']) || null;
      base.question_id = firstValue(wrapper, ['questionId', 'question_id', 'queId', 'que_id']) || firstValue(req, ['questionId', 'question_id', 'queId', 'que_id']) || null;
      base.feedback = firstValue(wrapper, ['feedback', 'understood']) || firstValue(req, ['feedback', 'understood']) || null;
    }

    if (eventType === 'task_list_sync' && wrapper) {
      const rawTasks = Array.isArray(wrapper) ? wrapper : firstArray(wrapper.list, wrapper.records, wrapper.tasks, wrapper.missions, wrapper.items);
      base.tasks = rawTasks.filter(t => t && typeof t === 'object').map(t => {
        const statusCode = t.status ?? t.taskStatus ?? t.finishStatus;
        let taskStatus = t.statusName || t.taskStatusName || null;
        if (!taskStatus) {
          if (statusCode === 2 || statusCode === 'finished' || t.finished === true) taskStatus = '已完成';
          else if (statusCode === 1 || statusCode === 'in_progress') taskStatus = '进行中';
          else if (statusCode === 0 || statusCode === 'not_started') taskStatus = '未开始';
          else taskStatus = '进行中';
        }
        return {
          task_id: t.missionId || t.taskId || t.id || null,
          task_name: t.unitName || t.taskName || t.missionName || t.title || null,
          book_id: t.bookId || t.book_id || base.book_id || null,
          book_name: t.bookName || t.book_name || base.book_name || null,
          module: moduleFromSubjectName(t.subjectName || t.bookName) || base.module || null,
          subject_id: t.subjectId || t.subject_id || base.subject_id || null,
          subject_name: t.subjectName || t.subject_name || base.subject_name || null,
          publish_time: formatDateYMD(t.createTime || t.publishTime || t.startTime) || t.createTime || t.publishTime || null,
          last_practice_time: formatDateYMD(t.lastPracticeTime || t.updateTime) || t.lastPracticeTime || null,
          task_type: t.taskTypeName || (Number(t.taskType) === 2 ? '一键复习' : '普通任务'),
          task_goal: t.targetLevelName || t.goalName || t.target || null,
          highest_evaluation: t.highestScoreAbstract || t.bestEvaluation || t.scoreAbstract || null,
          task_status: taskStatus
        };
      });
      base.task_count = base.tasks.length;
    }

    if (eventType === 'unit_tree_loaded' && wrapper) {
      const rawUnits = Array.isArray(wrapper) ? wrapper : firstArray(wrapper.units, wrapper.chapters, wrapper.tree, wrapper.list, wrapper.items, wrapper.xUnitScoreDTOs);
      let chapterCount = 0;
      base.units = rawUnits.filter(u => u && typeof u === 'object').map(u => {
        const children = firstArray(u.children, u.chapters, u.unitScoreDTOs, u.items, u.subUnits);
        chapterCount += children.length || 1;
        return {
          unit_id: u.unitId || u.punitId || u.id || null,
          unit_name: u.unitName || u.punitName || u.name || u.title || null,
          chapters: children.filter(c => c && typeof c === 'object').map(c => ({
            unit_id: c.unitId || c.id || null,
            unit_name: c.unitName || c.name || c.title || null,
            error_url: (detectedId && (c.unitId || c.id))
              ? `https://zhiyouxue100.com/trot/member/teacher/student/error/info?account=${detectedId}&unitId=${c.unitId || c.id}`
              : null
          }))
        };
      });
      base.total_chapters = chapterCount;
    }

    if (eventType === 'wrong_book_sync') {
      const wrongRows = Array.isArray(wrapper) ? wrapper : [wrapper];
      const countFromRows = wrongRows.reduce((total, row) => {
        const value = firstValue(row, ['wrongTimes', 'wrong_times', 'wrongNum', 'wrong_num', 'count', 'total']);
        const numeric = Number(value);
        return total + (Number.isFinite(numeric) && numeric > 0 ? numeric : 0);
      }, 0);
      base.subject_name = wrongRows.map(row => firstValue(row, ['subjectName', 'subject_name'])).filter(Boolean).join(', ') || firstValue(req, ['subjectName', 'subject_name']);
      base.wrong_times = countFromRows || firstValue(responseForShape, ['wrongTimes', 'wrong_times', 'count', 'total']);
      base.wrong_num = base.wrong_times || firstValue(responseForShape, ['wrongNum', 'wrong_num']);
      base.right_num = firstValue(responseForShape, ['rightNum', 'right_num']);
    }

    // --- student_login ---
    if (eventType === 'student_login' && wrapper) {
      base.login_account = (req && req.account) || wrapper.account || wrapper.userId || base.user_id;
      base.student_name = wrapper.name || base.user_name;
      // The upstream login response calls this balanceAmount, while the
      // dashboard and sync importer use balance_coins/points terminology.
      const points = firstValue(wrapper, [
        'balanceCoins', 'balance_coins', 'balanceAmount', 'points', 'point',
        'coins', 'coin', 'score'
      ]);
      base.balance_amount = points;
      base.balance_coins = points;
      base.points = points;
      base.team_name = wrapper.teamName || base.team_name;
    }

    return base;
  }

  if (typeof window !== 'undefined') {
    window.__zyxExtract = { buildEvent, match, SUBJECT_MAP, computeEvaluation };
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { buildEvent, match, SUBJECT_MAP, computeEvaluation };
  }
})();

