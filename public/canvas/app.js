'use strict';
/* WonderClip Ad Studio demo: shared engine.
   /canvas/           live workspace (index.html)
   /canvas/presenter  same engine plus the slide deck, replaying recorded runs (window.WC_MODE = 'presenter')
   All Model Studio calls go through the app server (/canvas/proxy/*), which adds the saved Studio
   credentials server-side; /canvas/local/* saves, cuts, uploads and merges files. */
const PRESENTER = window.WC_MODE === 'presenter';
// Recorded gallery (presenter-boot.js): presenter page that only plays bundled recordings. No API settings,
// no live runs, no local server. window.WC_SHARE = { run: '<runId>', runs: [meta], view?: 'replay'|'result' }
// view (optional, used by demos.html): skip the welcome card and open straight into that recording view.
const SHARE = window.WC_SHARE || null;
let REPLAY = null;   // { rec, speed, live, title } while a recording plays back

/* =====================================================================
   Constants
   ===================================================================== */
const ORDER = ['brief', 'concept', 'assets', 'story', 'video', 'edit', 'final'];
const LAYOUT = {
  brief:   { x: 0,    y: 40, w: 340 },
  concept: { x: 410,  y: 0,  w: 390 },
  assets:  { x: 870,  y: 50, w: 450 },
  story:   { x: 1390, y: 0,  w: 410 },
  video:   { x: 1870, y: 50, w: 480 },
  edit:    { x: 2420, y: 0,  w: 440 },
  final:   { x: 2930, y: 50, w: 430 },
};
const KIND = { brief: 'input', concept: 't2t', assets: 't2i', story: 't2t', video: 'r2v', edit: 'v2v', final: 'out' };
const NODE_ICON = { brief: 'package', concept: 'sparkles', assets: 'image', story: 'board', video: 'film', edit: 'wand', final: 'clapper' };
const MODELS = {
  vlm:   ['qwen4-max', 'qwen3-vl-plus', 'qwen3-vl-flash', 'qwen-vl-max', 'qwen3-vl-235b-a22b-instruct', 'qwen3.5-plus'],
  llm:   ['qwen4-max', 'qwen3.8-flash', 'qwen3.7-max', 'qwen3.7-plus', 'deepseek-v4-pro', 'kimi-k3', 'glm-5.3'],
  iedit: ['qwen-image-2.1', 'qwen-image-edit-max', 'qwen-image-edit-plus', 'qwen-image-edit', 'wan2.7-image-pro', 'wan2.7-image'],
  igen:  ['qwen-image-3.0', 'qwen-image-3.0-pro', 'qwen-image-max', 'wan2.7-image-pro', 'wan2.7-image'],
};
// Video models and the request shape each needs (checked against the workspace on 2026-10-07).
// single: can render the whole ad as one take (multi-shot inside one generation).
const VMODELS = {
  'wan3.0-video':       { family: 'wan3', maxDur: 30, minDur: 2, maxRefs: 10, single: true, res: ['480P', '720P', '1080P'] },
  'wan3.0-video-prime': { family: 'wan3', maxDur: 30, minDur: 2, maxRefs: 10, single: true, res: ['480P', '720P', '1080P'] },
  'wan2.7-r2v':         { family: 'wan27', maxDur: 15, minDur: 2, maxRefs: 5, single: false, res: ['720P', '1080P'], neg: true },
};
// Editing models. maxIn: longest clip one request can edit; longer takes are cut into segments.
const EMODELS = {
  'wan2.7-videoedit':          { maxIn: 10, media: 'video', audioSetting: true, extend: true, res: ['720P', '1080P'] },
  'wan3.0-video':              { maxIn: 15, media: 'reference_video', res: ['480P', '720P', '1080P'] },
  'wan3.0-video-prime':        { maxIn: 15, media: 'reference_video', res: ['480P', '720P', '1080P'] },
};
const vmodel = id => VMODELS[id] || { family: 'wan27', maxDur: 15, minDur: 2, maxRefs: 5, single: false, res: ['720P', '1080P'], custom: true };
const emodel = id => EMODELS[id] || { maxIn: 10, media: 'video', audioSetting: true, res: ['720P', '1080P'], custom: true };
const TRANSITIONS = ['none', 'fade', 'dissolve', 'fadeblack', 'fadewhite', 'smoothleft', 'circleopen'];
const SIZES = ['1024*1024', '864*1536', '1536*864'];
const POLL_MS = 5000;
const URL_TTL = 23 * 3600e3;   // generated-result URLs live 24h
const OSS_TTL = 40 * 3600e3;   // temporary uploads live 48h
const NEG = 'dialogue, speech, talking, voiceover, narration, singing, lip sync, subtitles, captions, on-screen text, watermark, deformed product, changed logo, distorted hands, blurry, low quality';
const AUDIO_RULE = 'Only music and sound effects: no dialogue, no voiceover, no narration, no singing.';
const EP = {
  chat:  '/compatible-mode/v1/chat/completions',
  image: '/api/v1/services/aigc/multimodal-generation/generation',
  video: '/api/v1/services/aigc/video-generation/video-synthesis',
  task:  id => `/api/v1/tasks/${id}`,
  models: '/compatible-mode/v1/models',
};
const REPLAY_TARGET = { concept: 9000, assets: 9000, story: 9000, video: 12000, edit: 9000, final: 5000 };

/* =====================================================================
   i18n
   ===================================================================== */
const I18N = {
  vi: {
    appSub: 'Demo quy trình sản xuất quảng cáo bằng AI',
    autoRun: 'Tự động chạy',
    autoBusy: 'Đang chạy…',
    stop: 'Dừng',
    reset: 'Đặt lại',
    apiSettings: 'Cài đặt API',
    langBtn: 'English',
    toPresenter: 'Thuyết trình',
    toLive: 'Không gian làm việc',
    presenterBadge: 'PRESENTER',
    shareOnly: 'Demo chia sẻ: chỉ phát lại bản ghi',
    shareKicker: 'Alibaba Cloud WonderClip × Model Studio',
    shareTitle: 'Từ một ảnh sản phẩm đến quảng cáo 30 giây',
    shareLead: 'Một quy trình sản xuất quảng cáo AI thực tế, phát lại đúng như bản ghi: ý tưởng → ảnh tham chiếu → storyboard → video → chỉnh sửa → quảng cáo hoàn chỉnh, kèm model, kết quả, thời gian và chi phí của từng bước.',
    shareDeck: 'Xem bài thuyết trình',
    shareDeckSub: 'Slide → demo từng bước → kết quả. Nhấn → để tiếp tục (khuyến nghị)',
    shareReplay: 'Phát lại quy trình',
    shareReplaySub: 'Bảy bước chạy lần lượt trên canvas (khoảng một phút)',
    shareResult: 'Xem kết quả',
    shareResultSub: 'Canvas hoàn chỉnh: tự mở ảnh, video và nhật ký API của từng bước',
    shareDemo: 'Chọn demo',
    shareDemoSub: 'Đổi bản ghi dùng cho bài thuyết trình và các slide kết quả',
    shareKeys: '→ · Space = tiếp / ← = lùi / L = ngôn ngữ / Esc = thoát',
    shareLang: 'English',
    fileBanner: 'Mở dưới dạng tệp, trang này không gọi được API. Hãy mở /canvas/ từ máy chủ Image Model Lab.',
    serverDown: 'Không kết nối được máy chủ Image Model Lab.',
    status_idle: 'Chờ',
    status_ready: 'Sẵn sàng',
    status_running: 'Đang chạy',
    status_done: 'Hoàn tất',
    status_error: 'Lỗi',
    status_skipped: 'Đã bỏ qua',
    status_filled: 'Đã điền',
    execute: 'Chạy bước này',
    rerun: 'Chạy lại',
    resume: 'Tiếp tục',
    runningBtn: 'Đang chạy…',
    skipBtn: 'Bỏ qua và tiếp tục',
    apiLog: 'Nhật ký gọi API',
    focus: 'Lấy nét nút này',
    needApi: 'Lưu thông tin Model Studio trong Global settings của ứng dụng chính',
    needServer: 'Máy chủ cục bộ chưa chạy',
    needBrief: 'Thêm ảnh sản phẩm và định hướng phong cách',
    needPrev: 'Hoàn thành bước trước đã',
    needFfmpeg: 'Cần có ffmpeg (xem bên dưới)',
    needClips: 'Thiếu tệp clip. Chạy lại bước video',
    assetsExpired: 'URL ảnh tham chiếu đã hết hạn (24 giờ). Tạo lại ảnh',
    isRunning: 'Đang chạy',
    downstreamRunning: 'Một bước sau đang chạy',
    replaying: 'Không khả dụng khi đang phát bản ghi',
    n_brief: 'Brief sản phẩm',
    n_concept: 'Định hướng sáng tạo',
    n_assets: 'Ảnh tham chiếu',
    n_story: 'Storyboard',
    n_video: 'Tạo video',
    n_edit: 'Chỉnh sửa video AI',
    n_final: 'Quảng cáo hoàn chỉnh',
    d_brief: 'Ảnh sản phẩm và định hướng sáng tạo cho quảng cáo.',
    d_concept: 'Model thị giác-ngôn ngữ phân tích ảnh sản phẩm và viết ý tưởng quảng cáo cùng prompt cho ảnh tham chiếu.',
    d_assets: 'Tạo ảnh tham chiếu làm nền tảng cho video, bằng cách chỉnh sửa ảnh sản phẩm hoặc tạo từ văn bản.',
    d_story: 'Model ngôn ngữ lên kế hoạch các cảnh quay và viết prompt video trỏ tới ảnh tham chiếu.',
    d_video: 'Tạo quảng cáo từ ảnh tham chiếu. Wan 3.0 dựng toàn bộ 30 giây trong một lần quay; các model khác làm từng cảnh.',
    d_edit: 'Chỉnh sửa video theo chỉ dẫn (chỉnh màu, phong cách). Clip được cắt thành các đoạn model xử lý được.',
    d_final: 'Ghép các clip thành một MP4 bằng ffmpeg và hiển thị bảng tổng kết.',
    k_brief: 'INPUT',
    k_concept: 'T2T · VLM',
    k_assets: 'T2I · IMAGE EDIT',
    k_story: 'T2T · LLM',
    k_video: 'R2V',
    k_edit: 'V2V EDIT',
    k_final: 'MERGE',
    photos: 'Ảnh sản phẩm',
    dropHint: 'Nhấp hoặc thả ảnh\n(tối đa 3)',
    productName: 'Tên sản phẩm',
    productNamePh: 'VD: Serum trà xanh Jeju 50ml',
    direction: 'Định hướng phong cách',
    directionPh: 'VD: Sáng sớm trong đồi trà xanh Jeju, tươi mới và thoáng đãng. Phụ nữ ngoài 20, ánh sáng tự nhiên, slow motion mơ màng. Kết bằng cận cảnh sản phẩm.',
    ratio: 'Tỷ lệ khung hình',
    shotsN: 'Số cảnh',
    shotDur: 'Độ dài cảnh',
    totalLen: 'Tổng <b>{total}s</b> · {n} cảnh × {d}s',
    sec: '{n}s',
    config: 'Cài đặt',
    model: 'Model',
    temperature: 'Sáng tạo (temperature)',
    editModel: 'Ảnh sản phẩm · model chỉnh sửa',
    genModel: 'Ảnh khác · model tạo ảnh',
    imgSize: 'Kích thước ảnh',
    promptExtend: 'Tự mở rộng prompt (prompt_extend)',
    resolution: 'Độ phân giải',
    includeProduct: 'Đồng thời gửi ảnh sản phẩm gốc làm tham chiếu',
    seed: 'Seed (tùy chọn)',
    custom: 'ID model tùy chỉnh…',
    customPrompt: 'Nhập ID model',
    notInWorkspace: 'không có trong workspace',
    mode: 'Chế độ tạo',
    modeSingle: 'Một lần quay (single generation)',
    modeShots: 'Từng cảnh một',
    modeSingleNA: 'Model này không dựng được một lần quay',
    singleTooLong: 'Một lần quay tối đa {max}s (hiện tại {total}s). Dùng ít cảnh hơn hoặc cảnh ngắn hơn trong brief',
    shotDurRange: '{model} hỗ trợ cảnh {min}–{max}s (hiện tại {d}s)',
    audioGen: 'Tạo âm thanh (nhạc & hiệu ứng)',
    take: 'Một lần quay',
    takeInfo: '{n} cảnh · {total}s · một lần tạo',
    editEnabled: 'Dùng bước chỉnh sửa AI',
    audio: 'Âm thanh',
    audioOrigin: 'Giữ âm thanh gốc',
    audioAuto: 'Tự động',
    editOff: 'Bỏ qua chỉnh sửa; các clip gốc được ghép nguyên trạng.',
    editThisShot: 'Chỉnh sửa cảnh này',
    editInstrPh: 'VD: Chỉnh màu điện ảnh tông ấm, thêm chút nhiễu phim',
    editGlobal: 'Chỉ dẫn chỉnh sửa (áp dụng cho toàn bộ quảng cáo)',
    editGlobalOn: 'Chỉnh sửa lần quay duy nhất',
    segPlan: '{model} chỉnh sửa tối đa {max}s mỗi yêu cầu, nên lần quay được cắt theo ranh giới cảnh thành {k} đoạn, chỉnh sửa rồi ghép lại.',
    segment: 'Đoạn {n}',
    shotsRange: 'Cảnh {a}–{b}',
    before: 'Gốc',
    after: 'Đã sửa',
    inputs: 'Đầu vào',
    promptSent: 'Prompt đã gửi',
    liveOut: 'Kết quả model',
    rawOut: 'Phản hồi thô (JSON)',
    reasoning: 'Đang suy luận… {n} ký tự',
    waiting: 'Đang chờ phản hồi…',
    streaming: 'Đang truyền {n} ký tự',
    logline: 'Ý tưởng',
    target: 'Đối tượng',
    mood: 'Không khí',
    music: 'Nhạc & âm thanh',
    palette: 'Bảng màu',
    productAnalysis: 'Phân tích sản phẩm',
    assetPlan: 'Kế hoạch ảnh tham chiếu',
    kind_product: 'Sản phẩm',
    kind_character: 'Nhân vật',
    kind_scene: 'Bối cảnh',
    kind_prop: 'Đạo cụ',
    fromPhoto: 'Chỉnh sửa từ ảnh sản phẩm',
    fromText: 'Văn bản → ảnh',
    prompt: 'Prompt',
    regen: 'Tạo lại',
    notGenerated: 'Chưa tạo',
    generating: 'Đang tạo',
    shot: 'Cảnh {n}',
    camera: 'Máy quay',
    sound: 'Âm thanh',
    editSuggest: 'Ý tưởng chỉnh sửa',
    videoPrompt: 'Prompt video ([A1] = tham chiếu)',
    cta: 'Câu kết',
    musicBed: 'Nhạc nền',
    sentPrompt: 'Prompt đã gửi',
    actualPrompt: 'Prompt sau khi model xử lý',
    retry: 'Thử lại',
    taskId: 'ID tác vụ',
    t_idle: 'Chờ',
    t_queued: 'Trong hàng đợi',
    t_SUBMITTING: 'Đang gửi',
    t_PENDING: 'Trong hàng đợi',
    t_RUNNING: 'Đang tạo',
    t_SUCCEEDED: 'Đang lưu',
    t_UPLOADING: 'Đang tải lên',
    t_SPLITTING: 'Đang cắt',
    t_running: 'Đang tạo',
    t_done: 'Hoàn tất',
    t_error: 'Thất bại',
    t_pass: 'Gốc',
    t_skipped: 'Đã bỏ qua',
    ffmpegOk: 'ffmpeg sẵn sàng',
    ffmpegMissing: 'Chưa cài ffmpeg. Chạy lệnh này trong terminal; hệ thống sẽ tự nhận.',
    copy: 'Sao chép',
    copied: 'Đã sao chép',
    timeline: 'Dòng thời gian',
    edited: 'Đã sửa',
    original: 'Gốc',
    download: 'Tải MP4',
    savedAt: 'Lưu vào',
    fileInfo: 'Tệp',
    finalWaiting: 'Quảng cáo đã ghép sẽ hiện ở đây',
    transition: 'Chuyển cảnh',
    fadeLen: 'Độ dài chuyển cảnh',
    tr_none: 'Không (cắt thẳng)',
    tr_fade: 'Fade',
    tr_dissolve: 'Dissolve',
    tr_fadeblack: 'Fade qua đen',
    tr_fadewhite: 'Fade qua trắng',
    tr_smoothleft: 'Trượt',
    tr_circleopen: 'Mở vòng tròn',
    trSingleNote: 'Một lần quay đã có sẵn các điểm cắt của model, nên không thêm chuyển cảnh (chỉ áp dụng ở chế độ từng cảnh).',
    summary: 'Tổng kết quy trình',
    sumStep: 'Bước',
    sumTime: 'Thời gian',
    sumOut: 'Kết quả',
    sumCost: 'Chi phí ước tính',
    sumTotal: 'Tổng',
    sumNote: 'Thời gian là tổng thời gian chạy các bước; chi phí ước tính theo giá niêm yết trong danh mục model của workspace.',
    sumAssets: '{n} tài nguyên',
    sumImages: '{n} ảnh',
    sumShots: '{n} cảnh',
    sumVideoSec: '{n}s video',
    sumEditSec: 'đã sửa {n}s',
    sumTokens: '{in} vào / {out} ra token',
    sumSkipped: 'Đã bỏ qua', na: 'chưa có',
    apiKey: 'Khóa API',
    host: 'Host (base URL)',
    hostPh: 'https://ws-xxxx.ap-southeast-1.maas.aliyuncs.com',
    remember: 'Ghi nhớ trong trình duyệt này',
    keyNote: 'Khóa API chỉ nằm trên máy chủ: canvas gọi Model Studio qua proxy của ứng dụng với thông tin đã lưu trong Global settings.',
    credsOk: 'Đang dùng thông tin Studio · {host}',
    credsMissing: 'Chưa lưu thông tin Model Studio. Mở Global settings trong ứng dụng chính.',
    openStudio: 'Mở ứng dụng chính',
    preset: 'Preset',
    presetNote: 'Áp dụng preset sẽ đặt lại kết quả và nạp brief, model và cài đặt từ bản ghi tương ứng (ảnh sản phẩm được giữ lại).',
    applyPreset: 'Áp dụng preset',
    presetApplied: 'Đã áp dụng preset',
    test: 'Kiểm tra kết nối',
    save: 'Lưu',
    cancel: 'Hủy',
    testing: 'Đang kiểm tra…',
    connOk: 'Đã kết nối · {n} model khả dụng',
    connFail: 'Kết nối thất bại: {e}',
    hostInvalid: 'Host phải có dạng https://….aliyuncs.com',
    saved: 'Đã lưu cài đặt API',
    autoRunning: 'Đang tự động chạy',
    autoDone: 'Tất cả các bước hoàn tất',
    stopped: 'Đã dừng',
    autoFailed: 'Tự động chạy đã dừng: {e}',
    resetConfirm: 'Xóa toàn bộ kết quả và làm lại từ đầu? (Brief và cài đặt được giữ nguyên.)',
    interrupted: 'Bị gián đoạn do tải lại trang. Chạy lại để tiếp tục.',
    someFailed: '{n} mục thất bại',
    badJson: 'Không phân tích được phản hồi model thành JSON',
    noImage: 'Không có ảnh trong phản hồi',
    tooMany: 'Chỉ thêm được tối đa 3 ảnh',
    fit: 'Vừa khung hình',
    follow: 'Bám theo',
    zoomIn: 'Phóng to',
    zoomOut: 'Thu nhỏ',
    w_brief: 'Ảnh · định hướng',
    w_concept: 'Prompt ảnh',
    w_assets: 'Ảnh tham chiếu',
    w_story: 'Prompt cảnh quay',
    w_video: 'Video',
    w_edit: 'Clip hoàn chỉnh',
    noCalls: 'Chưa có lệnh gọi API',
    request: 'Yêu cầu',
    response: 'Phản hồi',
    polls: '{n} lần thăm dò',
    run: 'Lượt chạy',
    stepMode: 'Từng bước',
    stepTip: 'Tạm dừng sau mỗi bước chờ người thuyết trình tiếp tục. Space · → · PageDown (clicker) cho bước tiếp theo',
    next: 'Tiếp: {node}',
    replay: 'Phát lại',
    replayTitle: 'Phát lại bản ghi',
    replaySpeed: 'Tốc độ phát',
    sp_present: 'Thuyết trình (khoảng 10s mỗi bước)',
    sp_1: 'Thời gian thực',
    sp_5: '5×',
    sp_20: '20×',
    noRecordings: 'Chưa có bản ghi. Mọi lượt chạy thực đều được tự động ghi lại.',
    recNote: 'Lượt chạy thực được ghi vào output\\<run id>\\run.json sau mỗi bước (ở cả trang workspace và trang thuyết trình).',
    exitReplay: 'Kết thúc phát lại',
    replayingNow: 'Đang phát lại',
    replayDone: 'Phát lại xong',
    complete: 'Hoàn chỉnh',
    partial: 'Một phần',
    loadFail: 'Không tải được bản ghi',
  },
  en: {
    appSub: 'AI ad production workflow demo', autoRun: 'Auto-run', autoBusy: 'Running…', stop: 'Stop', reset: 'Reset', apiSettings: 'API settings', langBtn: 'Tiếng Việt',
    toPresenter: 'Presenter', toLive: 'Workspace', presenterBadge: 'PRESENTER',
    shareOnly: 'Shared demo: plays a recorded run only', shareKicker: 'Alibaba Cloud WonderClip × Model Studio',
    shareTitle: 'From one product photo to a 30-second ad', shareLead: 'A real AI ad-production run, played back exactly as it was recorded: concept → reference images → storyboard → video → editing → final ad, with the model, output, time and cost of every step.',
    shareDeck: 'Watch the presentation', shareDeckSub: 'Slides → step-by-step demo → results. Press → to advance (recommended)',
    shareReplay: 'Replay the workflow', shareReplaySub: 'The seven steps run one after another on the canvas (about a minute)',
    shareResult: 'Go to the result', shareResultSub: 'The finished canvas: open every step’s images, videos and API log yourself',
    shareDemo: 'Choose demo', shareDemoSub: 'Switch the recording used by the presentation and the result slides',
    shareKeys: '→ · Space = next / ← = back / L = language / Esc = leave', shareLang: 'Tiếng Việt',
    fileBanner: 'Opened as a file, this page cannot call the API. Open /canvas/ from the Image Model Lab server.',
    serverDown: 'Cannot reach the Image Model Lab server.',
    status_idle: 'Waiting', status_ready: 'Ready', status_running: 'Running', status_done: 'Done', status_error: 'Error', status_skipped: 'Skipped', status_filled: 'Filled in',
    execute: 'Execute this step', rerun: 'Run again', resume: 'Resume', runningBtn: 'Running…', skipBtn: 'Skip and continue',
    apiLog: 'API call log', focus: 'Focus this node',
    needApi: 'Save Model Studio credentials in Global settings of the main app', needServer: 'The local server is not running', needBrief: 'Add a product photo and a style direction',
    needPrev: 'Complete the previous step first', needFfmpeg: 'ffmpeg is required (see below)', needClips: 'Clip files are missing. Re-run the video step',
    assetsExpired: 'Reference image URLs expired (24h). Regenerate the images',
    isRunning: 'Running', downstreamRunning: 'A later step is running', replaying: 'Not available while a recording plays',
    n_brief: 'Product brief', n_concept: 'Creative direction', n_assets: 'Reference images', n_story: 'Storyboard', n_video: 'Video generation', n_edit: 'AI video editing', n_final: 'Final ad',
    d_brief: 'Product photos and the creative direction for the ad.',
    d_concept: 'A vision-language model studies the product photo and writes the ad concept and reference-image prompts.',
    d_assets: 'Builds the reference images the video is anchored on, by editing the product photo or generating from text.',
    d_story: 'A language model plans the shots and writes video prompts that point at the references.',
    d_video: 'Generates the ad from the reference images. Wan 3.0 renders all 30s in one take; other models go shot by shot.',
    d_edit: 'Edits the video from an instruction (color grade, style). Clips are cut into segments the model can take.',
    d_final: 'Merges the clips into a single MP4 with ffmpeg and shows a run summary.',
    k_brief: 'INPUT', k_concept: 'T2T · VLM', k_assets: 'T2I · IMAGE EDIT', k_story: 'T2T · LLM', k_video: 'R2V', k_edit: 'V2V EDIT', k_final: 'MERGE',
    photos: 'Product photos', dropHint: 'Click or drop\n(up to 3)', productName: 'Product name', productNamePh: 'e.g. Jeju Green Tea Serum 50ml',
    direction: 'Style direction', directionPh: 'e.g. Early morning in a Jeju green tea field, fresh and airy. Women in their 20s, natural light, dreamy slow motion. End on a product close-up.',
    ratio: 'Aspect ratio', shotsN: 'Shots', shotDur: 'Shot length', totalLen: '<b>{total}s</b> total · {n} shots × {d}s', sec: '{n}s',
    config: 'Settings', model: 'Model', temperature: 'Creativity (temperature)', editModel: 'Product images · edit model', genModel: 'Other images · generation model', imgSize: 'Image size',
    promptExtend: 'Auto prompt extension (prompt_extend)', resolution: 'Resolution', includeProduct: 'Also pass the original product photo as a reference', seed: 'Seed (optional)',
    custom: 'Custom model ID…', customPrompt: 'Enter a model ID', notInWorkspace: 'not in workspace',
    mode: 'Generation mode', modeSingle: 'One take (single generation)', modeShots: 'Shot by shot', modeSingleNA: 'This model cannot render a single take',
    singleTooLong: 'A single take can be at most {max}s (currently {total}s). Use fewer or shorter shots in the brief',
    shotDurRange: '{model} supports shots of {min}–{max}s (currently {d}s)',
    audioGen: 'Generate audio (music & SFX)', take: 'Single take', takeInfo: '{n} shots · {total}s · one generation',
    editEnabled: 'Use the AI editing step', audio: 'Audio', audioOrigin: 'Keep original audio', audioAuto: 'Auto',
    editOff: 'Editing is skipped; the original clips are merged as they are.', editThisShot: 'Edit this shot', editInstrPh: 'e.g. Warm cinematic color grade with subtle film grain',
    editGlobal: 'Edit instruction (applied to the whole ad)', editGlobalOn: 'Edit the single take',
    segPlan: '{model} edits at most {max}s per request, so the take is cut at shot boundaries into {k} segments, edited, and rejoined.',
    segment: 'Segment {n}', shotsRange: 'Shots {a}–{b}', before: 'Original', after: 'Edited',
    inputs: 'Inputs', promptSent: 'Prompt sent', liveOut: 'Model output', rawOut: 'Raw response (JSON)', reasoning: 'Reasoning… {n} chars', waiting: 'Waiting for response…', streaming: 'Streaming {n} chars',
    logline: 'Concept', target: 'Target', mood: 'Mood', music: 'Music & sound', palette: 'Palette', productAnalysis: 'Product analysis', assetPlan: 'Reference asset plan',
    kind_product: 'Product', kind_character: 'Character', kind_scene: 'Scene', kind_prop: 'Prop',
    fromPhoto: 'Edit of product photo', fromText: 'Text → image', prompt: 'Prompt', regen: 'Regenerate', notGenerated: 'Not generated yet', generating: 'Generating',
    shot: 'Shot {n}', camera: 'Camera', sound: 'Sound', editSuggest: 'Edit idea', videoPrompt: 'Video prompt ([A1] = reference)', cta: 'Closing line', musicBed: 'Music bed',
    sentPrompt: 'Prompt sent', actualPrompt: 'Prompt as processed by the model', retry: 'Retry', taskId: 'Task ID',
    t_idle: 'Waiting', t_queued: 'Queued', t_SUBMITTING: 'Submitting', t_PENDING: 'Queued', t_RUNNING: 'Generating', t_SUCCEEDED: 'Saving', t_UPLOADING: 'Uploading', t_SPLITTING: 'Cutting',
    t_running: 'Generating', t_done: 'Done', t_error: 'Failed', t_pass: 'Original', t_skipped: 'Skipped',
    ffmpegOk: 'ffmpeg ready', ffmpegMissing: 'ffmpeg is not installed. Run this in a terminal; it is picked up automatically.', copy: 'Copy', copied: 'Copied',
    timeline: 'Timeline', edited: 'Edited', original: 'Original', download: 'Download MP4', savedAt: 'Saved to', fileInfo: 'File', finalWaiting: 'The merged ad appears here',
    transition: 'Shot transition', fadeLen: 'Transition length', tr_none: 'None (hard cut)', tr_fade: 'Fade', tr_dissolve: 'Dissolve', tr_fadeblack: 'Fade through black', tr_fadewhite: 'Fade through white', tr_smoothleft: 'Slide', tr_circleopen: 'Circle open',
    trSingleNote: 'A single take already has the model\'s own cuts, so no transitions are added (they apply in shot-by-shot mode).',
    summary: 'Run summary', sumStep: 'Step', sumTime: 'Time', sumOut: 'Output', sumCost: 'Est. cost', sumTotal: 'Total',
    sumNote: 'Time is the sum of step run times; cost is estimated from the list prices in the workspace model catalog.',
    sumAssets: '{n} assets', sumImages: '{n} images', sumShots: '{n} shots', sumVideoSec: '{n}s of video', sumEditSec: '{n}s edited', sumTokens: '{in} in / {out} out tokens', sumSkipped: 'Skipped', na: 'n/a',
    apiKey: 'API key', host: 'Host (base URL)', hostPh: 'https://ws-xxxx.ap-southeast-1.maas.aliyuncs.com', remember: 'Remember in this browser',
    keyNote: 'The API key stays on the server: the canvas calls Model Studio through the app proxy with the credentials saved in Global settings.',
    credsOk: 'Using Studio credentials · {host}', credsMissing: 'No Model Studio credentials saved yet. Open Global settings in the main app.', openStudio: 'Open main app',
    preset: 'Preset', presetNote: 'Applying a preset resets the results and loads the brief, models and settings of that recorded run (product photos are kept).',
    applyPreset: 'Apply preset', presetApplied: 'Preset applied',
    test: 'Test connection', save: 'Save', cancel: 'Cancel', testing: 'Testing…', connOk: 'Connected · {n} models available', connFail: 'Connection failed: {e}', hostInvalid: 'Host must look like https://….aliyuncs.com', saved: 'API settings saved',
    autoRunning: 'Auto-running', autoDone: 'All steps complete', stopped: 'Stopped', autoFailed: 'Auto-run stopped: {e}',
    resetConfirm: 'Clear all results and start over? (The brief and settings are kept.)', interrupted: 'Interrupted by a page reload. Run again to resume.',
    someFailed: '{n} item(s) failed', badJson: 'Could not parse the model response as JSON', noImage: 'No image in the response', tooMany: 'You can add up to 3 photos',
    fit: 'Fit all', follow: 'Follow', zoomIn: 'Zoom in', zoomOut: 'Zoom out',
    w_brief: 'Photos · direction', w_concept: 'Asset prompts', w_assets: 'Reference images', w_story: 'Shot prompts', w_video: 'Video', w_edit: 'Final clips',
    noCalls: 'No API calls yet', request: 'Request', response: 'Response', polls: '{n} polls', run: 'Run',
    stepMode: 'Step by step', stepTip: 'Pauses after every step until the presenter continues. Space · → · PageDown (clicker) for the next step',
    next: 'Next: {node}', replay: 'Replay', replayTitle: 'Replay a recording', replaySpeed: 'Playback speed',
    sp_present: 'Presentation (about 10s per step)', sp_1: 'Real time', sp_5: '5×', sp_20: '20×',
    noRecordings: 'No recordings yet. Every live run is recorded automatically.',
    recNote: 'Live runs are recorded to output\\<run id>\\run.json after every step (in both the workspace and presenter pages).',
    exitReplay: 'End replay', replayingNow: 'Replaying', replayDone: 'Replay finished', complete: 'Complete', partial: 'Partial', loadFail: 'Could not load the recording',
  },
};
let LANG = lsGet('wc-lang') === 'vi' ? 'vi' : 'en';
function t(k, vars) {
  let s = I18N[LANG][k] ?? I18N.en[k] ?? k;
  if (vars) for (const v in vars) s = s.split('{' + v + '}').join(vars[v]);
  return s;
}

/* =====================================================================
   Utilities
   ===================================================================== */
function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } }
function lsDel(k) { try { localStorage.removeItem(k); } catch {} }
function ssGet(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
function ssSet(k, v) { try { sessionStorage.setItem(k, v); } catch {} }
function ssDel(k) { try { sessionStorage.removeItem(k); } catch {} }
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const slug = s => String(s).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
const fileOf = p => p ? String(p).split('?')[0].split('/').pop() : null;
const fresh24 = ts => !!ts && Date.now() - ts < URL_TTL;
const abortError = () => new DOMException('Aborted', 'AbortError');
function fmtDur(ms) { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }
function fmtBytes(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB'; }
function fmtMoney(v) { if (v == null || isNaN(v)) return t('na'); if (v === 0) return '$0'; return '$' + (v >= 1 ? v.toFixed(2) : v >= 0.01 ? v.toFixed(3) : v.toFixed(4)); }
// VND reference conversion for the Vietnam pitch. One configurable rate; the USD list price stays the source of truth.
const VND_PER_USD = 26000;   // reference rate, Nov 2026 (update here if needed)
function fmtVnd(v, lower) { if (v == null || isNaN(v)) return ''; if (v === 0) return '0 ₫'; const raw = v * VND_PER_USD; const d = raw >= 1000 ? Math.round(raw / 1000) * 1000 : Math.round(raw); return (lower ? '≥ ' : '≈ ') + d.toLocaleString('vi-VN') + ' ₫'; }
const vndNote = () => LANG === 'vi'
  ? `Tỷ giá tham khảo ${VND_PER_USD.toLocaleString('vi-VN')} ₫/USD · 11/2026`
  : `Reference rate ${VND_PER_USD.toLocaleString('en-US')} VND/USD · Nov 2026`;
// Exact VND figures (e.g. Vietnam market rates); ₫ is the only currency symbol used here.
const fmtVndAmount = v => (v == null || isNaN(v)) ? '' : Math.round(v).toLocaleString('vi-VN') + ' ₫';
function newRunId() { const d = new Date(), p = n => String(n).padStart(2, '0'); return `run-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; }
// local files are overwritten on re-runs, so version their URLs to dodge the media cache
// saved files are recorded as /output/<run>/<file>; the app serves them under /canvas/output/
const outUrl = path => path && path.startsWith('/output/') ? '/canvas' + path : path;
function mediaUrl(path, ver, frag) { if (!path) return ''; return outUrl(path) + (path.startsWith('/output/') && ver ? `?v=${ver}` : '') + (frag || ''); }
// Replay step controls: a skip makes in-flight replay sleeps resolve early so the current step finishes now.
let replaySkipping = false;   // finish the current step's remaining waits instantly
let replaySkipWait = false;   // bypass the next step-mode pause once (Right after a skip)
let replaySkipAll = false;    // bypass every pause + instant sleeps (Skip demo button)
const replaySkipWaits = new Set();
function sleep(ms, signal) {
  return new Promise((res, rej) => {
    if (signal?.aborted) return rej(abortError());
    const replay = signal && replayCtl && signal === replayCtl.signal;
    if (replay && (replaySkipping || replaySkipAll)) return res();
    let wait = null;
    const done = () => { if (wait) replaySkipWaits.delete(wait); signal?.removeEventListener('abort', onAbort); res(); };
    const onAbort = () => { clearTimeout(id); if (wait) replaySkipWaits.delete(wait); rej(abortError()); };
    const id = setTimeout(done, Math.max(0, ms));
    if (replay) { wait = { finish: () => { clearTimeout(id); done(); } }; replaySkipWaits.add(wait); }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
function skipReplayStep() {
  if (!REPLAY || replaySkipping) return false;   // ignore Right while a seek/skip fast-forward is already in flight
  replaySkipping = true; replaySkipWait = true;
  for (const w of [...replaySkipWaits]) w.finish();
  return true;
}
function skipReplayAll() {
  if (!REPLAY) return false;
  replaySkipAll = true; replaySkipping = true;
  for (const w of [...replaySkipWaits]) w.finish();
  if (pendingNext) advance();
  return true;
}
function setPath(obj, path, val) {
  const ks = path.split('.'); let o = obj;
  for (let i = 0; i < ks.length - 1; i++) { if (o[ks[i]] == null) return; o = o[ks[i]]; }
  o[ks[ks.length - 1]] = val;
}
function sanitize(obj) {
  if (obj == null) return obj;
  return JSON.parse(JSON.stringify(obj, (k, v) => (typeof v === 'string' && v.startsWith('data:') && v.length > 200) ? `${v.slice(0, 32)}… (${fmtBytes(v.length * 0.75)} base64)` : v));
}
function parseJSONLoose(text) {
  const s = String(text || '').replace(/```(?:json)?/gi, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error(t('badJson'));
  const body = s.slice(a, b + 1);
  try { return JSON.parse(body); } catch (e) {
    // models sometimes echo the // comments from the schema or leave trailing commas
    const cleaned = body.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str || '').replace(/,(\s*[}\]])/g, '$1');
    try { return JSON.parse(cleaned); } catch { throw new Error(t('badJson') + ': ' + e.message); }
  }
}
function hlJSON(obj) {
  const s = esc(typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2));
  return s.replace(/(&quot;(?:\\.|[^\\&]|&(?!quot;))*?&quot;)(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/gi,
    (m, str, colon, kw, num) => str ? (colon ? `<span class="k">${str}</span>${colon}` : `<span class="s">${str}</span>`) : kw ? `<span class="b">${kw}</span>` : `<span class="n">${num}</span>`);
}
async function pool(items, n, fn) {
  const q = [...items]; const workers = [];
  for (let i = 0; i < Math.min(n, q.length); i++) workers.push((async () => { while (q.length) await fn(q.shift()); })());
  await Promise.all(workers);
}
function toast(msg, kind = '') {
  const el = document.createElement('div'); el.className = 'toast ' + kind; el.textContent = msg;
  $('#toasts').appendChild(el); setTimeout(() => el.remove(), kind === 'bad' ? 7000 : 3500);
}
const ICONS = {
  package: '<path d="M21 8 12 3 3 8v8l9 5 9-5V8z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  sparkles: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.7 1.8 1.8.7-1.8.7L19 20l-.7-1.8-1.8-.7 1.8-.7z"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
  board: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 10v10M15 10v10"/>',
  film: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 3v18M17 3v18M3 7.5h4M3 12h18M3 16.5h4M17 7.5h4M17 16.5h4"/>',
  wand: '<path d="M15 4V2M15 10V8M11 6h2M17 6h2M3 21 13.5 10.5"/><path d="m12.5 9.5 2 2"/>',
  clapper: '<path d="M4 11h16v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z"/><path d="m4 11-.6-3.5L18 5l.6 3.5z"/><path d="m8 6.8 2 3.4M13 6l2 3.4"/>',
  play: '<path d="M7 4v16l13-8z" fill="currentColor" stroke="none"/>',
  next: '<path d="M5 5v14l10-7z" fill="currentColor" stroke="none"/><path d="M18 5v14"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
  replay: '<path d="M3 12a9 9 0 1 0 2.6-6.4"/><path d="M3 4v5h5"/><path d="M10 9l5 3-5 3z" fill="currentColor"/>',
  steps: '<path d="M4 19h4v-4h4v-4h4V7h4"/>',
  present: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M12 16v4M8 20h8"/>',
  code: '<path d="m8 8-4 4 4 4M16 8l4 4-4 4"/>',
  focus: '<path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3"/><circle cx="12" cy="12" r="3"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
};
const icon = (n, s = 16) => `<svg class="i" viewBox="0 0 24 24" style="width:${s}px;height:${s}px">${ICONS[n] || ''}</svg>`;

/* =====================================================================
   Config: the API key never reaches the browser. The server proxies Model Studio with the
   credentials saved in the main app; /canvas/local/status reports whether they exist and the host.
   ===================================================================== */
let CFG = { host: '' };
function validHost(h) { try { const u = new URL(h); return u.protocol === 'https:' && u.hostname.endsWith('.aliyuncs.com'); } catch { return false; } }
let SERVER = { ok: false, ffmpeg: null, creds: false, checked: false };
const apiReady = () => SERVER.ok && SERVER.creds;
// "Product ads" presets (product-ads-presets.js); the first one seeds a fresh canvas
const PRESETS = Array.isArray(window.WC_PRESETS) ? window.WC_PRESETS : [];
const presetSettings = id => (PRESETS.find(x => x.id === id) || PRESETS[0])?.settings || {};
const canAct = () => !REPLAY && apiReady();

/* Model catalog from the workspace: prices for the summary and "not in workspace" hints */
let CATALOG = (() => { try { return JSON.parse(lsGet('wc-catalog') || 'null'); } catch { return null; } })();
function parsePrices(p) {
  const tier = Array.isArray(p) ? p[0] : p, out = {};
  for (const e of tier?.prices || []) {
    const v = parseFloat(e.price); if (isNaN(v)) continue;
    switch (e.type) {
      case 'input_token': out.in = v; break;
      case 'output_token': out.out = v; break;
      case 'image_number': out.img = v; break;
      case 'qima_output_1k': if (out.img == null) out.img = v; break;
      case 'video_ratio_480p': out.v480 = v; break;
      case 'video_ratio_720p': out.v720 = v; break;
      case 'video_ratio_1080p': out.v1080 = v; break;
    }
  }
  return out;
}
async function loadCatalog(force) {
  if (!apiReady() || (!force && CATALOG && Date.now() - CATALOG.at < 12 * 3600e3)) return;
  try {
    const models = {};
    for (let p = 1; p <= 6; p++) {
      const res = await fetch(`/canvas/proxy/api/v1/models?page_no=${p}&page_size=100`);
      if (!res.ok) break;
      const list = (await res.json()).output?.models || [];
      for (const m of list) models[m.model] = parsePrices(m.prices);
      if (list.length < 100) break;
    }
    if (Object.keys(models).length) {
      CATALOG = { at: Date.now(), models };
      lsSet('wc-catalog', JSON.stringify(CATALOG));
      if (!REPLAY) ORDER.forEach(id => renderNode(id, true));
      updateChrome();
    }
  } catch {}
}
// prices: the given run's saved snapshot, then the replayed recording's, then the live catalog
const price = (m, st) => { const k = String(m).split(' or ')[0]; return st?.prices?.[k] || (REPLAY && REPLAY.rec?.prices?.[k]) || CATALOG?.models?.[k] || null; };
const emit = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail }));

/* =====================================================================
   State (separate per page so the two pages never overwrite each other)
   ===================================================================== */
const STATE_KEY = SHARE ? 'wc-state-v2-share' : PRESENTER ? 'wc-state-v2-presenter' : 'wc-state-v2';
function freshState(prev) {
  // sections missing from prev come from the default "Product ads" preset
  const p = { ...presetSettings(), ...(prev || {}) };
  return {
    v: 2,
    runId: newRunId(),
    brief: p.brief ? { images: [], ...p.brief } : { images: [], product: '', direction: '', ratio: '9:16', shots: 5, shotDur: 6 },
    concept: { status: 'idle', model: p.concept?.model ?? 'qwen3-vl-plus', temperature: p.concept?.temperature ?? 0.8, raw: '', data: null, prompt: null, usage: null, error: null },
    assets: { status: 'idle', editModel: p.assets?.editModel ?? 'qwen-image-edit-max', genModel: p.assets?.genModel ?? 'qwen-image-3.0', size: p.assets?.size ?? '1024*1024', promptExtend: p.assets?.promptExtend ?? false, items: [], error: null },
    story: { status: 'idle', model: p.story?.model ?? 'qwen4-max', temperature: p.story?.temperature ?? 0.7, raw: '', data: null, prompt: null, usage: null, error: null },
    video: { status: 'idle', model: p.video?.model ?? 'wan3.0-video', mode: p.video?.mode ?? 'single', resolution: p.video?.resolution ?? '720P', audio: p.video?.audio ?? true, promptExtend: p.video?.promptExtend ?? true, includeProduct: p.video?.includeProduct ?? false, seed: p.video?.seed ?? '', ran: null, take: null, shots: [], error: null },
    edit: { status: 'idle', enabled: p.edit?.enabled ?? true, model: p.edit?.model ?? 'wan2.7-videoedit', resolution: p.edit?.resolution ?? '720P', audio: p.edit?.audio ?? 'origin', promptExtend: p.edit?.promptExtend ?? false, shotCfg: [], global: { enabled: false, instruction: '' }, units: [], error: null },
    final: { status: 'idle', transition: p.final?.transition ?? 'fade', fade: p.final?.fade ?? 0.5, result: null, clips: [], error: null },
    calls: { concept: [], assets: [], story: [], video: [], edit: [], final: [] },
  };
}
let S = loadState();
function loadState() {
  let s;
  try { s = JSON.parse(lsGet(STATE_KEY) || 'null'); } catch { s = null; }
  if (!s || s.v !== 2) {
    // first visit after the update: keep the brief from the previous version of the page
    let old = null; try { old = JSON.parse(lsGet('wc-state-v1') || 'null'); } catch {}
    const brief = s?.brief || old?.brief;
    return freshState(brief ? { brief: { ...brief, shots: 5, shotDur: 6 } } : null);
  }
  const base = freshState();
  for (const k of Object.keys(base)) if (s[k] == null) s[k] = base[k];
  for (const k of ORDER) if (k !== 'brief') s[k] = Object.assign({}, base[k], s[k]);
  s.brief = Object.assign({}, base.brief, s.brief);
  s.calls = Object.assign({}, base.calls, s.calls);
  // whatever was mid-flight when the page closed is now interrupted (video tasks keep their id and can resume)
  const stop = h => { h.status = 'error'; h.error = t('interrupted'); };
  for (const k of ORDER) if (s[k].status === 'running') stop(s[k]);
  for (const it of s.assets.items || []) if (['running', 'queued'].includes(it.status)) stop(it);
  for (const h of [s.video.take, ...(s.video.shots || []), ...(s.edit.units || [])]) if (h && ['SUBMITTING', 'UPLOADING', 'SPLITTING'].includes(h.status)) stop(h);
  return s;
}
let saveTimer = null;
function save() {
  if (REPLAY) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    if (!lsSet(STATE_KEY, JSON.stringify(S))) {
      // quota: drop the logs first, then the photos
      const lite = { ...S, calls: freshState().calls };
      if (!lsSet(STATE_KEY, JSON.stringify(lite))) lsSet(STATE_KEY, JSON.stringify({ ...lite, brief: { ...S.brief, images: [] } }));
    }
  }, 300);
}

/* =====================================================================
   API layer (Model Studio calls go through the local proxy)
   ===================================================================== */
let abortCtl = new AbortController();
const running = {};   // nodeId -> promise
let autoRunning = false;
let followOn = lsGet('wc-follow') !== '0';
let stepMode = PRESENTER && lsGet('wc-step') !== '0';
let pendingNext = null;   // { id, resolve, reject } while step mode waits for the presenter
let TIME_SCALE = 1;       // >1 during replay so running timers show the recorded (real) time

// the server adds Authorization from the saved Studio credentials
function authHeaders() { return {}; }
async function rawFetch(path, { method = 'POST', body, isAsync, ossResolve } = {}) {
  const headers = authHeaders();
  if (body != null) headers['Content-Type'] = 'application/json';
  if (isAsync) headers['X-DashScope-Async'] = 'enable';
  if (ossResolve) headers['X-DashScope-OssResourceResolve'] = 'enable';
  return fetch('/canvas/proxy' + path, { method, headers, body: body != null ? JSON.stringify(body) : undefined, signal: abortCtl.signal });
}
function logStart(node, method, path, req, label) {
  const entry = { id: Math.random().toString(36).slice(2), at: Date.now(), method, path, label: label || '', req: sanitize(req), status: null, res: null, ms: null, polls: 0 };
  S.calls[node].unshift(entry);
  if (S.calls[node].length > 40) S.calls[node].length = 40;
  refreshLog(node);
  return entry;
}
function logEnd(node, entry, status, res) {
  entry.status = status; entry.res = sanitize(res); entry.ms = Date.now() - entry.at;
  save(); refreshLog(node);
}
function apiError(status, data, fallback) {
  const code = data?.code || data?.error?.code || data?.output?.code || status;
  const msg = data?.message || data?.error?.message || data?.output?.message || fallback || '';
  return new Error(`${code}: ${msg}`.trim());
}
async function apiJSON(node, method, path, body, { isAsync, ossResolve, label } = {}) {
  const entry = logStart(node, method, path, body, label);
  let res, data;
  try {
    res = await rawFetch(path, { method, body, isAsync, ossResolve });
    const txt = await res.text();
    try { data = JSON.parse(txt); } catch { data = { raw: txt.slice(0, 2000) }; }
  } catch (e) { logEnd(node, entry, 'ERR', { error: e.message }); throw e; }
  logEnd(node, entry, res.status, data);
  if (!res.ok || (data.code && !data.output)) throw apiError(res.status, data, data.raw);
  return data;
}
async function chatStream(node, model, messages, temperature, onDelta) {
  const body = { model, messages, temperature: Number(temperature), stream: true, stream_options: { include_usage: true } };
  const entry = logStart(node, 'POST', EP.chat, body, model + ' · stream');
  const res = await rawFetch(EP.chat, { body }).catch(e => { logEnd(node, entry, 'ERR', { error: e.message }); throw e; });
  if (!res.ok) {
    const txt = await res.text(); let data; try { data = JSON.parse(txt); } catch { data = { raw: txt }; }
    logEnd(node, entry, res.status, data); throw apiError(res.status, data, txt.slice(0, 300));
  }
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = '', text = '', reasoning = 0, usage = null, chunks = 0, finish = null;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const d = line.slice(5).trim();
        if (!d || d === '[DONE]') continue;
        let j; try { j = JSON.parse(d); } catch { continue; }
        if (j.error) throw apiError(200, j);
        chunks++;
        if (j.usage) usage = j.usage;
        const ch = j.choices?.[0];
        if (ch?.finish_reason) finish = ch.finish_reason;
        if (ch?.delta?.content) text += ch.delta.content;
        if (ch?.delta?.reasoning_content) reasoning += ch.delta.reasoning_content.length;
        onDelta?.(text, reasoning);
      }
    }
  } catch (e) { logEnd(node, entry, 'ERR', { error: e.message, partial: text }); throw e; }
  logEnd(node, entry, 200, { streamed_chunks: chunks, finish_reason: finish, usage, content: text });
  return { text, usage };
}
async function pollTask(node, taskId, label, onStatus) {
  const entry = logStart(node, 'GET', EP.task(taskId), null, label + ' · polling');
  for (;;) {
    let res, data;
    try {
      res = await rawFetch(EP.task(taskId), { method: 'GET' });
      data = await res.json().catch(() => ({}));
    } catch (e) { logEnd(node, entry, 'ERR', { error: e.message }); throw e; }
    entry.polls++; logEnd(node, entry, res.status, data);
    if (!res.ok) throw apiError(res.status, data);
    const st = data.output?.task_status;
    onStatus?.(st, data.output);
    if (st === 'SUCCEEDED') return data;
    if (['FAILED', 'CANCELED', 'UNKNOWN'].includes(st)) throw apiError(res.status, data, st);
    await sleep(POLL_MS, abortCtl.signal);
  }
}
async function saveLocal(url, name) {
  const res = await fetch('/canvas/local/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, run: S.runId, name }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || 'save failed');
  return data;
}
// local server steps (cut, upload, merge) show up in the API log like any other call
async function localPost(node, path, body, label, withAuth) {
  const entry = logStart(node, 'POST', path, body, label);
  let res, data;
  try {
    res = await fetch('/canvas' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(withAuth ? authHeaders() : {}) }, body: JSON.stringify(body), signal: abortCtl.signal });
    data = await res.json().catch(() => ({}));
  } catch (e) { logEnd(node, entry, 'ERR', { error: e.message }); throw e; }
  logEnd(node, entry, res.status, data);
  if (!res.ok) throw new Error(data.message || data.error || `${path} failed`);
  return data;
}
async function checkServer() {
  if (SHARE || location.protocol === 'file:') { SERVER = { ok: false, ffmpeg: null, creds: false, checked: true }; return; }
  try {
    const r = await fetch('/canvas/local/status', { cache: 'no-store' });
    const d = await r.json();
    SERVER = { ok: !!d.ok, ffmpeg: d.ffmpeg || null, ffmpegUnavailable: !!d.ffmpegUnavailable, creds: !!d.creds, outDir: d.outDir, checked: true };
    CFG = { host: typeof d.host === 'string' ? d.host : '' };
  } catch { SERVER = { ok: false, ffmpeg: null, creds: false, checked: true }; }
}

/* =====================================================================
   Readiness & status
   ===================================================================== */
const OK = { ok: true };
const NO = reason => ({ ok: false, reason });
const briefComplete = () => S.brief.images.length > 0 && S.brief.direction.trim().length > 0;
// status is set before the first render of a run, so check it too (running[] fills only after the run starts)
const isRunning = id => !!running[id] || S[id]?.status === 'running';
const vMode = () => S.video.ran?.mode || S.video.mode;   // the mode the existing video was made with
const totalDur = () => (S.story.data?.shots || []).reduce((a, s) => a + Number(s.duration || 0), 0) || fmtSpec().total;
function readiness(id) {
  if (REPLAY) return NO(t('replaying'));
  if (id === 'brief') return briefComplete() ? OK : NO(t('needBrief'));
  if (!SERVER.ok) return NO(t(SHARE ? 'shareOnly' : 'needServer'));
  if (isRunning(id)) return NO(t('isRunning'));
  if (ORDER.slice(ORDER.indexOf(id) + 1).some(isRunning)) return NO(t('downstreamRunning'));
  if (id !== 'final' && !apiReady()) return NO(t('needApi'));
  switch (id) {
    case 'concept': return briefComplete() ? OK : NO(t('needBrief'));
    case 'assets': return S.concept.status === 'done' && S.assets.items.length ? OK : NO(t('needPrev'));
    case 'story': return S.assets.status === 'done' ? OK : NO(t('needPrev'));
    case 'video': {
      if (S.story.status !== 'done' || !S.story.data?.shots?.length) return NO(t('needPrev'));
      if (S.assets.items.some(it => it.status === 'done' && !fresh24(it.finishedAt))) return NO(t('assetsExpired'));
      const m = vmodel(S.video.model), total = totalDur();
      if (S.video.mode === 'single') {
        if (!m.single) return NO(t('modeSingleNA'));
        if (total > m.maxDur) return NO(t('singleTooLong', { max: m.maxDur, total }));
      } else {
        const bad = S.story.data.shots.find(s => s.duration < m.minDur || s.duration > m.maxDur);
        if (bad) return NO(t('shotDurRange', { model: S.video.model, min: m.minDur, max: m.maxDur, d: bad.duration }));
      }
      return OK;
    }
    case 'edit': {
      if (S.video.status !== 'done') return NO(t('needPrev'));
      if (S.edit.enabled && !SERVER.ffmpeg) return NO(t('needFfmpeg'));
      return OK;
    }
    case 'final': {
      if (!['done', 'skipped'].includes(S.edit.status)) return NO(t('needPrev'));
      if (!SERVER.ffmpeg) return NO(t('needFfmpeg'));
      const plan = finalPlan();
      if (!plan.clips.length || plan.clips.some(c => !c.file)) return NO(t('needClips'));
      return OK;
    }
  }
  return NO('');
}
function displayStatus(id) {
  if (id === 'brief') return briefComplete() ? 'filled' : 'idle';
  if (isRunning(id)) return 'running';
  const st = S[id].status;
  if (['done', 'error', 'skipped'].includes(st)) return st;
  if (REPLAY) return 'idle';
  return readiness(id).ok ? 'ready' : 'idle';
}
function headerModel(id) {
  switch (id) {
    case 'concept': return S.concept.model;
    case 'assets': return `${S.assets.editModel} / ${S.assets.genModel}`;
    case 'story': return S.story.model;
    case 'video': return `${S.video.model} · ${S.video.mode === 'single' ? t('take') : t('modeShots')}`;
    case 'edit': return S.edit.enabled ? S.edit.model : t('sumSkipped');
    case 'final': return `ffmpeg · ${t('tr_' + S.final.transition)}`;
  }
  return '';
}
// keep dependent settings valid after a model or mode change
function normalizeConfig() {
  const V = S.video, m = vmodel(V.model);
  if (!m.res.includes(V.resolution)) V.resolution = m.res.includes('720P') ? '720P' : m.res[0];
  if (V.mode === 'single' && !m.single) V.mode = 'shots';
  const E = S.edit, em = emodel(E.model);
  if (!em.res.includes(E.resolution)) E.resolution = em.res.includes('720P') ? '720P' : em.res[0];
}

/* =====================================================================
   Execution
   ===================================================================== */
function clearNode(id, hard) {
  const n = S[id];
  n.status = 'idle'; n.error = null; n.startedAt = null; n.finishedAt = null;
  S.calls[id] = [];
  if (id === 'concept') Object.assign(n, { raw: '', data: null, prompt: null, usage: null });
  if (id === 'assets') n.items = [];
  if (id === 'story') Object.assign(n, { raw: '', data: null, prompt: null, usage: null });
  if (id === 'video') Object.assign(n, { shots: [], take: null, ran: null });
  if (id === 'edit') { n.units = []; if (hard) Object.assign(n, { shotCfg: [], global: { enabled: false, instruction: '' } }); }
  if (id === 'final') Object.assign(n, { result: null, clips: [], joins: [] });
}
function invalidateAfter(id, partial) {
  const i = ORDER.indexOf(id);
  for (const n of ORDER.slice(i + 1)) {
    if (partial && n === 'story') continue;
    clearNode(n, !partial && i <= ORDER.indexOf('story'));
  }
  for (const n of ORDER.slice(i + 1)) renderNode(n);
}
async function execute(id, opts = {}) {
  const r = readiness(id);
  if (!r.ok) throw new Error(r.reason);
  if (abortCtl.signal.aborted) abortCtl = new AbortController();
  const node = S[id];
  const fresh = node.status === 'done' || node.status === 'skipped';
  const p = (async () => {
    invalidateAfter(id, opts.only != null);
    node.status = 'running'; node.error = null; node.startedAt = Date.now(); node.finishedAt = null;
    renderNode(id); updateChrome(); if (followOn) focusNode(id, true);
    emit('wc:node', { id });
    try {
      await RUN[id]({ ...opts, fresh: opts.only != null ? false : fresh });
      if (node.status === 'running') node.status = 'done';
    } catch (e) {
      node.status = 'error';
      node.error = e.name === 'AbortError' ? t('stopped') : e.message;
      throw e;
    } finally {
      node.finishedAt = Date.now();
      delete running[id];
      save(); renderNode(id);
      if (id !== 'final') renderNode('final', true);   // keeps the run summary current
      updateChrome(); recordRun();
    }
  })();
  running[id] = p;
  updateChrome();
  return p;
}
function execSafe(id, opts) { execute(id, opts).catch(e => { if (e.name !== 'AbortError') toast(`${t('n_' + id)}: ${e.message}`, 'bad'); }); }

// opts.waitFirst: also pause before the first step (the presentation opens the demo on the brief)
async function autoRun(opts = {}) {
  if (autoRunning || REPLAY) return;
  autoRunning = true;
  if (abortCtl.signal.aborted) abortCtl = new AbortController();
  updateChrome();
  let first = true;
  try {
    for (const id of ORDER.slice(1)) {
      if (running[id]) await running[id];
      if (['done', 'skipped'].includes(S[id].status)) continue;
      if (first && opts.waitFirst) focusNode('brief', true);
      if ((!first || opts.waitFirst) && stepMode) await waitNext(id);
      first = false;
      const r = readiness(id);
      if (!r.ok) throw new Error(`${t('n_' + id)}: ${r.reason}`);
      setRunText(id);
      await execute(id);
    }
    toast(t('autoDone'), 'ok');
    focusNode('final', true);
  } catch (e) {
    if (e.name === 'AbortError') toast(t('stopped'));
    else toast(t('autoFailed', { e: e.message }), 'bad');
  } finally {
    autoRunning = false; pendingNext = null; setRunText(); updateChrome();
  }
}
// step mode: the run waits here until the presenter moves on
function waitNext(id) {
  return new Promise((resolve, reject) => { pendingNext = { id, resolve, reject }; updateChrome(); emit('wc:wait', { id }); });
}
function advance() {
  const p = pendingNext; if (!p) return;
  pendingNext = null; p.resolve(); updateChrome();
}
// a fresh controller is created lazily by the next execute()/autoRun(), so queued work sees the abort
function stopAll() {
  abortCtl.abort();
  if (pendingNext) { const p = pendingNext; pendingNext = null; p.reject(abortError()); }
}
function throwIfStopped(list) {
  if (list.some(x => x && x.error === t('stopped'))) throw abortError();
}

const RUN = {};

/* ---- 2. creative direction ---- */
function langName() { return LANG === 'vi' ? 'Vietnamese' : 'English'; }
function fmtSpec() { const b = S.brief; return { ratio: b.ratio, shots: Number(b.shots), dur: Number(b.shotDur), total: Number(b.shots) * Number(b.shotDur) }; }
function conceptSystem() {
  const f = fmtSpec(), L = langName();
  return `You are the creative director of WonderClip, Alibaba Cloud's AI video production studio. You plan short-form video ads that are produced entirely with AI image and video models.

Look carefully at the attached product photo(s). Plan a ${f.total}-second ${f.ratio} video ad made of ${f.shots} shots of ${f.dur} seconds each.

Return ONLY a JSON object (no markdown) with this shape:
{
  "title": string,               // ad title, in ${L}
  "logline": string,             // one-sentence concept, in ${L}
  "target": string,              // target audience, in ${L}
  "mood": string,                // in ${L}
  "palette": [string],           // 3-5 hex colors
  "music": string,               // music and sound design direction, in ${L}
  "product_description": string, // precise visual description of the product in the photo, in English
  "assets": [
    { "id": "A1", "name": string /* ${L} */, "kind": "product" | "character" | "scene" | "prop",
      "use_product_photo": boolean, "prompt": string /* English */ }
  ]
}

Rules for "assets" (they become reference images for a reference-to-video model):
- 3 to 4 assets with ids A1, A2, ...
- A1 is the product hero shot with use_product_photo = true. Its prompt is an EDIT instruction applied to the product photo: keep the product exactly as it is (shape, colors, label text, logo, proportions) and change only the background, lighting and staging to fit the concept.
- "character" assets: exactly one person, face and outfit clearly visible, simple neutral background, no text.
- "scene" assets: the environment only, no people, no text.
- Prompts are detailed (subject, composition, lighting, lens, style) and contain no on-image text other than the product's own label.
- All assets share one consistent look that matches the style direction.`;
}
RUN.concept = async () => {
  const c = S.concept, b = S.brief, f = fmtSpec();
  const user = `Product name: ${b.product.trim() || '(see photo)'}\nStyle direction: ${b.direction.trim()}\nFormat: ${f.ratio}, ${f.total}s total, ${f.shots} shots × ${f.dur}s`;
  c.prompt = { system: conceptSystem(), user, images: b.images.length };
  c.raw = ''; c.data = null; c.usage = null;
  renderNode('concept');
  const content = [...b.images.map(im => ({ type: 'image_url', image_url: { url: im.dataUrl } })), { type: 'text', text: user }];
  const { text, usage } = await chatStream('concept', c.model, [{ role: 'system', content: c.prompt.system }, { role: 'user', content }], c.temperature, (txt, rlen) => liveUpdate('concept', txt, rlen));
  c.raw = text; c.usage = usage;
  const data = parseJSONLoose(text);
  if (!Array.isArray(data.assets) || !data.assets.length) throw new Error(t('badJson') + ': assets');
  const KINDS = ['product', 'character', 'scene', 'prop'];
  data.assets = data.assets.slice(0, 5).map((a, i) => ({ ...a, id: `A${i + 1}`, kind: KINDS.includes(a.kind) ? a.kind : 'prop' }));
  c.data = data;
  S.assets.items = data.assets.map(a => ({ id: a.id, name: a.name || a.id, kind: a.kind, useProduct: !!a.use_product_photo, prompt: a.prompt || '', status: 'idle' }));
  renderNode('assets');
};

/* ---- 3. reference images ---- */
function findImageUrl(d) {
  const content = d?.output?.choices?.[0]?.message?.content;
  if (Array.isArray(content)) { const hit = content.find(c => c.image); if (hit) return hit.image; }
  return d?.output?.results?.[0]?.url || null;
}
RUN.assets = async ({ fresh, only }) => {
  const A = S.assets;
  const idxs = only != null ? [only] : A.items.map((_, i) => i).filter(i => fresh || A.items[i].status !== 'done');
  for (const i of idxs) Object.assign(A.items[i], { status: 'queued', url: null, local: null, error: null });
  renderNode('assets');
  await pool(idxs, 3, genAsset);
  throwIfStopped(A.items);
  const bad = A.items.filter(x => x.status !== 'done').length;
  if (bad) throw new Error(t('someFailed', { n: bad }));
};
async function genAsset(i) {
  const A = S.assets, it = A.items[i];
  if (abortCtl.signal.aborted) { it.status = 'error'; it.error = t('stopped'); renderAsset(i); return; }
  it.status = 'running'; it.startedAt = Date.now(); renderAsset(i);
  try {
    const useEdit = it.useProduct && S.brief.images.length > 0;
    const model = useEdit ? A.editModel : A.genModel;
    const content = [];
    if (useEdit) S.brief.images.slice(0, 3).forEach(im => content.push({ image: im.dataUrl }));
    content.push({ text: it.prompt });
    const body = { model, input: { messages: [{ role: 'user', content }] }, parameters: { size: A.size, n: 1, watermark: false, prompt_extend: !!A.promptExtend } };
    const data = await apiJSON('assets', 'POST', EP.image, body, { label: `${it.id} · ${model}` });
    const url = findImageUrl(data);
    if (!url) throw new Error(t('noImage'));
    it.url = url; it.model = model;
    try { it.local = (await saveLocal(url, `asset_${it.id}.png`)).path; } catch {}
    it.status = 'done'; it.error = null;
  } catch (e) {
    it.status = 'error'; it.error = e.name === 'AbortError' ? t('stopped') : e.message;
  } finally {
    it.finishedAt = Date.now(); save(); renderAsset(i); updateChrome();
  }
}

/* ---- 4. storyboard ---- */
function storySystem() {
  const f = fmtSpec(), L = langName();
  const single = S.video.mode === 'single' && vmodel(S.video.model).single;
  const how = single
    ? `All shots are generated together as ONE continuous ${f.total}-second take by a model that handles multi-shot storytelling: hard cuts between shots and one continuous music bed. The shots are fed to it with timestamps.`
    : `Each shot is generated separately by a reference-to-video model, then the shots are joined with short crossfades.`;
  return `You are the storyboard artist and video prompt writer at WonderClip. Turn the approved ad concept into exactly ${f.shots} shots of ${f.dur} seconds each (${f.total}s total, ${f.ratio}).

${how} In prompts, refer to a reference image ONLY by its bracketed id, e.g. [A1]. Use only ids from the list.

Return ONLY a JSON object (no markdown):
{
  "shots": [
    { "id": 1, "title": string /* ${L} */, "duration": ${f.dur}, "refs": ["A1", ...],
      "prompt": string /* English */, "camera": string /* English */,
      "sound": string /* English */, "edit": string /* English or "" */ }
  ],
  "music": string,        /* English: the one music track that runs under the whole ad */
  "global_edit": string,  /* English or "": one AI-edit instruction applied uniformly to the whole ad */
  "cta": string           /* closing tagline, ${L} */
}

Rules:
- Shot 1 hooks attention within the first 2 seconds. The last shot is a product hero moment.
- Every shot that shows the product references the product hero asset.
- At most 4 refs per shot, and every id in "refs" appears in that shot's prompt as [Ax].
- "prompt" is one paragraph of 50-100 words: subject and action, setting, camera movement, lighting and style. The product must look exactly like its reference.
- "sound": sound effects and how the music feels in that shot. No dialogue, voiceover, narration or singing.
- No on-screen text or subtitles anywhere.
- "edit": an optional per-shot instruction for an AI video editor applied after generation, such as a color grade or style tweak that keeps the content intact. Use "" when not needed. Give an edit to at most 2 shots.
- "global_edit": an optional subtle look for the whole ad (e.g. "Apply a warm cinematic color grade with soft film grain"). Use "" when not needed.
- Keep visual continuity between shots: same palette, light and characters.`;
}
RUN.story = async () => {
  const st = S.story, c = S.concept.data;
  const assets = S.assets.items.filter(it => it.status === 'done').map(it => ({ id: it.id, kind: it.kind, name: it.name, description: it.prompt }));
  const brief = { title: c.title, logline: c.logline, target: c.target, mood: c.mood, palette: c.palette, music: c.music, product_description: c.product_description, style_direction: S.brief.direction };
  const user = `Approved concept:\n${JSON.stringify(brief, null, 2)}\n\nReference images:\n${JSON.stringify(assets, null, 2)}`;
  st.prompt = { system: storySystem(), user };
  st.raw = ''; st.data = null; st.usage = null;
  renderNode('story');
  const { text, usage } = await chatStream('story', st.model, [{ role: 'system', content: st.prompt.system }, { role: 'user', content: user }], st.temperature, (txt, rlen) => liveUpdate('story', txt, rlen));
  st.raw = text; st.usage = usage;
  const data = parseJSONLoose(text);
  if (!Array.isArray(data.shots) || !data.shots.length) throw new Error(t('badJson') + ': shots');
  const f = fmtSpec(), ids = new Set(S.assets.items.map(a => a.id));
  data.shots = data.shots.slice(0, f.shots).map((s, i) => ({
    id: i + 1, title: s.title || t('shot', { n: i + 1 }), duration: f.dur,
    refs: [...new Set((s.refs || []).filter(r => ids.has(r)))].slice(0, 4),
    prompt: s.prompt || '', camera: s.camera || '', sound: s.sound || '', edit: s.edit || '',
  }));
  data.music = data.music || ''; data.global_edit = data.global_edit || '';
  st.data = data;
  const E = S.edit;
  E.shotCfg = data.shots.map(s => ({ enabled: !!s.edit.trim(), instruction: s.edit }));
  const g = data.global_edit.trim() || data.shots.map(s => s.edit).find(x => x && x.trim()) || '';
  E.global = { enabled: !!g, instruction: g };
  renderNode('video'); renderNode('edit');
};

/* ---- 5. video generation ---- */
function refMedia(ids, maxRefs) {
  const byId = Object.fromEntries(S.assets.items.map(a => [a.id, a]));
  const withPhoto = S.video.includeProduct && S.brief.images[0];
  const used = [...new Set(ids)].filter(id => byId[id]?.url).slice(0, maxRefs - (withPhoto ? 1 : 0));
  const media = [], map = {};
  used.forEach((id, k) => { media.push({ type: 'reference_image', url: byId[id].url }); map[id] = `Image ${k + 1}`; });
  if (withPhoto) { media.push({ type: 'reference_image', url: S.brief.images[0].dataUrl }); map.P = `Image ${media.length}`; }
  return { media, map };
}
// the storyboard writes [A1]; R2V wants "Image 1", numbered by position in the media list
const TOKEN = /\[(A\d+)\]|\b(A\d+)\b/g;
const mentioned = text => [...String(text).matchAll(TOKEN)].map(m => m[1] || m[2]);
const withRefs = (text, map) => String(text).replace(TOKEN, (m, a, b) => map[a || b] || m);
function videoParams(duration) {
  const V = S.video, m = vmodel(V.model);
  const p = { resolution: V.resolution, ratio: S.brief.ratio, duration, prompt_extend: !!V.promptExtend, watermark: false };
  if (m.family === 'wan3') p.audio = !!V.audio;
  if (String(V.seed).trim() !== '') p.seed = Number(V.seed);
  return p;
}
function shotRequest(spec) {
  const V = S.video, m = vmodel(V.model);
  const { media, map } = refMedia([...(spec.refs || []), ...mentioned(spec.prompt)], m.maxRefs);
  let prompt = withRefs(spec.prompt, map);
  if (map.P) prompt += ` The product looks exactly like ${map.P}.`;
  prompt += ` Audio: ${spec.sound || 'fitting background music and subtle sound effects'}. ${AUDIO_RULE}`;
  const input = { prompt, media };
  if (m.family === 'wan27') input.negative_prompt = NEG;
  return { body: { model: V.model, input, parameters: videoParams(Number(spec.duration)) }, prompt, map };
}
// single take: every storyboard shot becomes a timestamped line of one prompt
function takeRequest() {
  const V = S.video, m = vmodel(V.model), d = S.story.data, shots = d.shots;
  const { media, map } = refMedia(S.assets.items.map(a => a.id), m.maxRefs);
  let t0 = 0;
  const lines = shots.map((s, i) => { const a = t0; t0 += Number(s.duration); return `Shot ${i + 1} (${a}-${t0}s): ${withRefs(s.prompt, map)}${s.camera ? ` Camera: ${s.camera}.` : ''}`; });
  const sounds = shots.map(s => s.sound).filter(Boolean).join('; ');
  let prompt = `A ${t0}-second ${S.brief.ratio} product commercial in ${shots.length} shots with hard cuts between shots.`;
  if (map.P) prompt += ` The product always looks exactly like ${map.P}.`;
  prompt += '\n' + lines.join('\n');
  prompt += `\nAudio: one continuous music track under the whole ad (${d.music || 'fitting background music'})${sounds ? `; sound effects: ${sounds}` : ''}. ${AUDIO_RULE} No on-screen text or subtitles.`;
  return { body: { model: V.model, input: { prompt, media }, parameters: videoParams(t0) }, prompt, map, duration: t0 };
}
// submit → poll → save, shared by takes, shots and edit segments; resumes a task that already has an id
async function runTask(node, h, label, prepare, saveName, rerender) {
  try {
    const resumable = h.taskId && ['PENDING', 'RUNNING', 'SUCCEEDED'].includes(h.status);
    if (!resumable) {
      Object.assign(h, { status: 'SUBMITTING', startedAt: Date.now(), finishedAt: null, error: null, remoteUrl: null, local: null, actualPrompt: null, taskId: null, usage: null });
      rerender();
      const { body, oss } = await prepare();
      h.status = 'SUBMITTING'; rerender();
      const data = await apiJSON(node, 'POST', EP.video, body, { isAsync: true, ossResolve: oss, label });
      h.taskId = data.output.task_id; h.status = data.output.task_status || 'PENDING';
      save(); rerender();
    }
    const res = await pollTask(node, h.taskId, label, st => { if (st && st !== h.status) { h.status = st; save(); rerender(); } });
    h.remoteUrl = res.output.video_url; h.actualPrompt = res.output.actual_prompt || res.output.orig_prompt || null; h.usage = res.usage || null;
    try { h.local = (await saveLocal(h.remoteUrl, saveName)).path; } catch (e) { h.saveError = e.message; }
    h.status = 'done'; h.error = null; h.finishedAt = Date.now();
  } catch (e) {
    if (e.name === 'AbortError' && h.taskId) h.error = t('stopped');   // the task keeps running server-side; resume later
    else { h.status = 'error'; h.error = e.name === 'AbortError' ? t('stopped') : e.message; h.finishedAt = Date.now(); }
  } finally { save(); rerender(); updateChrome(); }
}
RUN.video = async ({ fresh, only }) => {
  const V = S.video, shots = S.story.data.shots;
  if (only == null || !V.ran) V.ran = { mode: V.mode, model: V.model, res: V.resolution };
  if (V.ran.mode === 'single') {
    if (fresh || !V.take) V.take = { status: 'idle' };
    renderNode('video');
    await runTask('video', V.take, `${t('take')} · ${V.model}`, async () => {
      const r = takeRequest();
      Object.assign(V.take, { prompt: r.prompt, map: r.map, model: V.model, dur: r.duration, res: V.resolution });
      return { body: r.body };
    }, 'take.mp4', renderTake);
    throwIfStopped([V.take]);
    if (V.take.status !== 'done') throw new Error(V.take.error || t('t_error'));
    return;
  }
  if (fresh || V.shots.length !== shots.length) V.shots = shots.map(s => ({ id: s.id, status: 'idle' }));
  const idxs = only != null ? [only] : V.shots.map((_, i) => i).filter(i => fresh || V.shots[i].status !== 'done');
  renderNode('video');
  await Promise.all(idxs.map(i => {
    const sh = V.shots[i], spec = shots[i];
    return runTask('video', sh, `${t('shot', { n: spec.id })} · ${V.model}`, async () => {
      const r = shotRequest(spec);
      Object.assign(sh, { prompt: r.prompt, map: r.map, model: V.model, dur: Number(spec.duration), res: V.resolution });
      return { body: r.body };
    }, `shot${spec.id}.mp4`, () => renderShot(i));
  }));
  throwIfStopped(V.shots);
  const bad = V.shots.filter(s => s.status !== 'done').length;
  if (bad) throw new Error(t('someFailed', { n: bad }));
};

/* ---- 6. AI video editing ---- */
function chunks(start, dur, max) {
  const n = Math.max(1, Math.ceil(dur / max)), out = [];
  let s = start;
  for (let i = 0; i < n; i++) { const d = Math.floor(dur / n) + (i < dur % n ? 1 : 0); out.push([s, d]); s += d; }
  return out;
}
// split the video into pieces the edit model accepts; single takes are cut only at shot boundaries
function planUnits() {
  const E = S.edit, em = emodel(E.model), shots = S.story.data?.shots || [];
  const units = [];
  if (vMode() === 'single') {
    let cur = null, t0 = 0;
    const push = () => { if (cur) units.push(cur); cur = null; };
    shots.forEach((s, i) => {
      const d = Number(s.duration);
      if (d > em.maxIn) { push(); chunks(t0, d, em.maxIn).forEach(([a, b]) => units.push({ shots: [i + 1], start: a, duration: b })); }
      else if (cur && cur.duration + d <= em.maxIn) { cur.duration += d; cur.shots.push(i + 1); }
      else { push(); cur = { shots: [i + 1], start: t0, duration: d }; }
      t0 += d;
    });
    push();
    const instruction = E.global.instruction.trim(), on = E.global.enabled && !!instruction;
    return units.map((u, k) => ({ ...u, key: `take:${u.start}-${u.start + u.duration}`, src: 'take', idx: k, whole: units.length === 1, enabled: on, instruction }));
  }
  shots.forEach((s, i) => {
    const d = Number(s.duration), cfg = E.shotCfg[i] || { enabled: false, instruction: '' };
    const parts = d > em.maxIn ? chunks(0, d, em.maxIn) : [[0, d]];
    const instruction = (cfg.instruction || '').trim();
    parts.forEach(([a, b]) => units.push({ key: `shot${i + 1}:${a}-${a + b}`, src: 'shot', shot: i, shots: [i + 1], start: a, duration: b, idx: units.length, whole: parts.length === 1, enabled: cfg.enabled && !!instruction, instruction }));
  });
  return units;
}
const editRows = () => (S.edit.units?.length ? S.edit.units : planUnits());
const srcFile = u => u.src === 'take' ? 'take.mp4' : `shot${u.shot + 1}.mp4`;
function srcRemote(u) {
  const h = u.src === 'take' ? S.video.take : S.video.shots[u.shot];
  return h?.remoteUrl && fresh24(h.finishedAt) ? h.remoteUrl : null;
}
function unitLabel(u) {
  const range = `${u.start}–${u.start + u.duration}s`;
  if (u.src === 'take') return u.whole ? t('take') : `${t('segment', { n: u.idx + 1 })} · ${range}`;
  return u.whole ? t('shot', { n: u.shot + 1 }) : `${t('shot', { n: u.shot + 1 })} · ${range}`;
}
const shotsLabel = u => u.shots.length > 1 ? t('shotsRange', { a: u.shots[0], b: u.shots[u.shots.length - 1] }) : t('shot', { n: u.shots[0] });
function editBody(u, url) {
  const E = S.edit, em = emodel(E.model), instr = u.instruction;
  if (em.media === 'reference_video') {
    // Wan 3.0 edits by reference; audio off here, the original sound is put back at merge time
    return { model: E.model, input: { prompt: `Edit Video 1: ${instr}. Keep everything else exactly as in Video 1: framing, camera motion, timing, people and the product.`, media: [{ type: 'reference_video', url }] },
      parameters: { resolution: E.resolution, ratio: S.brief.ratio, duration: Math.max(2, Math.round(u.duration)), audio: false, prompt_extend: false, watermark: false } };
  }
  const parameters = { resolution: E.resolution, watermark: false };
  if (em.audioSetting) parameters.audio_setting = E.audio;
  if (em.extend) parameters.prompt_extend = !!E.promptExtend;
  return { model: E.model, input: { prompt: instr, media: [{ type: 'video', url }] }, parameters };
}
RUN.edit = async ({ fresh, only }) => {
  const E = S.edit;
  if (!E.enabled) { E.status = 'skipped'; return; }
  const prev = Object.fromEntries((E.units || []).map(u => [u.key, u]));
  E.units = planUnits().map(u => {
    const p = prev[u.key];
    const keep = p && !fresh && p.model === E.model && p.instruction === u.instruction;
    if (!u.enabled) return { ...u, model: E.model, status: 'pass', seg: keep ? p.seg : null, segVer: keep ? p.segVer : null };
    return keep ? { ...p, ...u, status: p.status } : { ...u, model: E.model, status: 'idle' };
  });
  renderNode('edit');
  if (!E.units.some(u => u.enabled)) return;   // nothing to edit: the final cut uses the original video
  await splitUnits();
  const idxs = only != null ? [only] : E.units.map((_, i) => i).filter(i => E.units[i].enabled && (fresh || E.units[i].status !== 'done'));
  await Promise.all(idxs.map(i => runEditUnit(i)));
  throwIfStopped(E.units);
  const bad = E.units.filter(u => u.enabled && u.status !== 'done').length;
  if (bad) throw new Error(t('someFailed', { n: bad }));
};
// cut the segments the edit (and later the merge) needs; a single take is rebuilt from all its segments
async function splitUnits() {
  const E = S.edit, groups = {};
  E.units.forEach((u, i) => {
    const needed = !u.whole && (u.src === 'take' || E.units.some(x => x.shot === u.shot && x.enabled));
    if (needed && !u.seg) (groups[srcFile(u)] ||= []).push(i);
  });
  for (const [src, idx] of Object.entries(groups)) {
    const segs = idx.map(i => ({ start: E.units[i].start, duration: E.units[i].duration, name: `seg_${slug(E.units[i].key)}.mp4` }));
    idx.forEach(i => { E.units[i].status = 'SPLITTING'; renderEditUnit(i); });
    try {
      await localPost('edit', '/local/split', { run: S.runId, file: src, segments: segs }, `ffmpeg · ${src}`);
      idx.forEach((i, k) => { Object.assign(E.units[i], { seg: segs[k].name, segVer: Date.now(), status: E.units[i].enabled ? 'idle' : 'pass' }); renderEditUnit(i); });
    } catch (e) {
      idx.forEach(i => { Object.assign(E.units[i], { status: 'error', error: e.name === 'AbortError' ? t('stopped') : e.message }); renderEditUnit(i); });
      throw e;
    } finally { save(); }
  }
}
function runEditUnit(i) {
  const E = S.edit, u = E.units[i], em = emodel(E.model);
  return runTask('edit', u, `${unitLabel(u)} · ${E.model}`, async () => {
    let url = u.whole ? srcRemote(u) : null, oss = false;
    if (!url) {
      // local file → Model Studio temporary storage (oss://, valid 48h)
      const file = u.whole ? srcFile(u) : u.seg;
      if (!file) throw new Error(t('needClips'));
      if (!u.ossUrl || u.ossFile !== file || Date.now() - (u.ossAt || 0) > OSS_TTL) {
        u.status = 'UPLOADING'; renderEditUnit(i);
        const up = await localPost('edit', '/local/upload', { run: S.runId, file, model: E.model }, `temp storage · ${file}`, true);
        Object.assign(u, { ossUrl: up.url, ossFile: file, ossAt: Date.now() });
      }
      url = u.ossUrl; oss = true;
    }
    u.audioOrig = em.media === 'reference_video' || E.audio === 'origin';
    return { body: editBody(u, url), oss };
  }, `edit_${slug(u.key)}.mp4`, () => renderEditUnit(i));
}

/* ---- 7. merge ---- */
function finalPlan() {
  const V = S.video, E = S.edit, shots = S.story.data?.shots || [], mode = vMode();
  const editedOK = E.status === 'done';
  const unitClip = u => {
    const ed = editedOK && u.status === 'done' && u.local;
    const orig = u.whole ? srcFile(u) : u.seg;
    return { label: unitLabel(u), file: ed ? fileOf(u.local) : orig, audioFile: ed && u.audioOrig ? orig : null, edited: !!ed, dur: u.duration };
  };
  if (mode === 'single') {
    const units = editedOK ? E.units : [];
    if (!units.some(u => u.status === 'done' && u.local)) {
      return { clips: V.take ? [{ label: t('take'), file: fileOf(V.take.local), edited: false, dur: V.take.dur || totalDur() }] : [], joins: [] };
    }
    return { clips: units.map(unitClip), joins: units.slice(1).map(() => 'cut') };
  }
  const clips = [], joins = [];
  V.shots.forEach((sh, i) => {
    const us = editedOK ? E.units.filter(u => u.shot === i) : [];
    const parts = us.some(u => u.status === 'done' && u.local) ? us.map(unitClip)
      : [{ label: t('shot', { n: i + 1 }), file: fileOf(sh.local), edited: false, dur: Number(shots[i]?.duration || sh.dur || 0) }];
    parts.forEach((p, k) => { if (clips.length) joins.push(k === 0 && S.final.transition !== 'none' ? 'fade' : 'cut'); clips.push(p); });
  });
  return { clips, joins };
}
RUN.final = async () => {
  const plan = finalPlan();
  S.final.clips = plan.clips; S.final.joins = plan.joins;
  const body = {
    run: S.runId, out: `wonderclip_ad_${S.runId}.mp4`,
    clips: plan.clips.map(c => ({ file: c.file, audioFile: c.audioFile || undefined })),
    joins: plan.joins, transition: S.final.transition === 'none' ? 'fade' : S.final.transition, fade: Number(S.final.fade),
  };
  S.final.result = await localPost('final', '/local/merge', body, 'ffmpeg · local');
};

/* =====================================================================
   Run summary (time + estimated cost from the workspace catalog)
   ===================================================================== */
const nodeMs = n => n?.startedAt && n?.finishedAt && n.finishedAt >= n.startedAt ? n.finishedAt - n.startedAt : null;
const addCost = (a, b) => a == null ? b : b == null ? a : a + b;
function vprice(model, res, st) { const p = price(model, st); return p ? (p['v' + String(res || '720P').replace(/P$/i, '')] ?? null) : null; }
function llmCost(model, u, st) {
  const p = price(model, st); if (!p || !u || p.in == null) return null;
  return ((u.prompt_tokens ?? u.input_tokens ?? 0) * p.in + (u.completion_tokens ?? u.output_tokens ?? 0) * (p.out ?? 0)) / 1e6;
}
function tokStr(u) {
  if (!u) return '';
  const i = u.prompt_tokens ?? u.input_tokens, o = u.completion_tokens ?? u.output_tokens;
  return i != null ? t('sumTokens', { in: i.toLocaleString(), out: (o ?? 0).toLocaleString() }) : '';
}
const secOf = h => Number(h.usage?.output_video_duration ?? h.usage?.duration ?? h.dur ?? h.duration ?? 0);
// run = any saved state (the live one by default, or a recording for the presentation slides)
function summaryRows(run = S) {
  const rows = [], c = run.concept, a = run.assets, st = run.story, V = run.video, E = run.edit, F = run.final;
  if (c.startedAt) rows.push({ id: 'concept', model: c.model, ms: nodeMs(c), out: c.data ? t('sumAssets', { n: c.data.assets.length }) : '', sub: tokStr(c.usage), cost: llmCost(c.model, c.usage, run) });
  if (a.startedAt) {
    const done = a.items.filter(i => i.status === 'done');
    let cost = null; done.forEach(i => { cost = addCost(cost, price(i.model, run)?.img ?? null); });
    rows.push({ id: 'assets', model: [...new Set(done.map(i => i.model))].join(', ') || `${a.editModel} / ${a.genModel}`, ms: nodeMs(a), out: t('sumImages', { n: done.length }), cost });
  }
  if (st.startedAt) rows.push({ id: 'story', model: st.model, ms: nodeMs(st), out: st.data ? t('sumShots', { n: st.data.shots.length }) : '', sub: tokStr(st.usage), cost: llmCost(st.model, st.usage, run) });
  if (V.startedAt) {
    const vids = (V.ran?.mode || V.mode) === 'single' ? [V.take].filter(x => x?.status === 'done') : V.shots.filter(x => x.status === 'done');
    const sec = vids.reduce((s, v) => s + secOf(v), 0), p = vprice(V.ran?.model || V.model, V.ran?.res || V.resolution, run);
    rows.push({ id: 'video', model: V.ran?.model || V.model, ms: nodeMs(V), out: t('sumVideoSec', { n: Math.round(sec) }), cost: p == null ? null : sec * p });
  }
  if (E.status === 'skipped') rows.push({ id: 'edit', model: t('sumSkipped'), ms: null, out: t('sumSkipped'), cost: 0 });
  else if (E.startedAt) {
    const done = (E.units || []).filter(u => u.status === 'done');
    const sec = done.reduce((s, u) => s + secOf(u), 0), p = vprice(E.model, E.resolution, run);
    rows.push({ id: 'edit', model: E.model, ms: nodeMs(E), out: t('sumEditSec', { n: Math.round(sec) }), cost: done.length ? (p == null ? null : sec * p) : 0 });
  }
  if (F.startedAt) rows.push({ id: 'final', model: 'ffmpeg', ms: nodeMs(F), out: F.result ? `${parseFloat(F.result.duration).toFixed(1)}s` : '', cost: 0 });
  return rows;
}
function summaryTotals(rows = summaryRows()) {
  let ms = 0, cost = 0, known = true, any = false;
  rows.forEach(r => { ms += r.ms || 0; if (r.cost == null) known = false; else { cost += r.cost; if (r.cost > 0) any = true; } });
  return { ms, cost: known || any ? cost : null, known };   // null = no prices at all (shown as n/a)
}
function priceSnapshot() {
  const ids = new Set([S.concept.model, S.story.model, S.assets.editModel, S.assets.genModel, ...S.assets.items.map(i => i.model), S.video.ran?.model, S.video.model, S.edit.model].filter(Boolean));
  const out = {};
  ids.forEach(id => { const p = price(id); if (p) out[id] = p; });
  return out;
}

/* =====================================================================
   Recording: every live run is saved to output/<run>/run.json (+ meta.json for the picker)
   ===================================================================== */
let recTimer = null;
function recordRun() {
  if (REPLAY || !SERVER.ok || !S.concept.startedAt) return;
  clearTimeout(recTimer);
  recTimer = setTimeout(async () => {
    try {
      const run = S.runId, q = n => `/canvas/local/save-json?run=${encodeURIComponent(run)}&name=${n}`;
      await fetch(q('run.json'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...S, prices: priceSnapshot() }) });
      const tot = summaryTotals();
      const meta = {
        runId: run, title: S.concept.data?.title || S.brief.product || run, product: S.brief.product, savedAt: Date.now(),
        complete: S.final.status === 'done', totalMs: tot.ms, cost: tot.cost,
        video: S.video.ran?.model || S.video.model, mode: S.video.ran?.mode || S.video.mode, lang: LANG,
        thumb: await thumbOf(S.brief.images[0]?.dataUrl),
      };
      await fetch(q('meta.json'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta) });
    } catch {}
  }, 800);
}
function thumbOf(dataUrl) {
  return new Promise(res => {
    if (!dataUrl) return res(null);
    const img = new Image();
    img.onload = () => {
      const k = 96 / Math.max(img.width, img.height), cv = document.createElement('canvas');
      cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      res(cv.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => res(null);
    img.src = dataUrl;
  });
}

/* =====================================================================
   Replay (presenter page): plays a recording back through the same nodes, no API calls
   ===================================================================== */
let replayCtl = null;
const rsleep = (ms, f) => sleep(Math.max(0, ms) / (f || 1), replayCtl.signal);
function replayFactor(id, rec) {
  const D = nodeMs(rec[id]) || 0;
  if (REPLAY.speed === 'present') return Math.max(1, D / REPLAY_TARGET[id]);
  return Math.max(1, Number(REPLAY.speed) || 1);
}
async function openReplayPicker() {
  const list = $('#recList');
  $('#replaySpeed').value = lsGet('wc-replay-speed') || 'present';
  $('#replayStep').checked = stepMode;
  list.innerHTML = `<div class="note">…</div>`;
  $('#replayModal').hidden = false;
  let recs = SHARE ? SHARE.runs : [];
  if (!SHARE) try { recs = (await (await fetch('/canvas/api/runs', { cache: 'no-store' })).json()).runs || []; } catch {}
  list.innerHTML = recs.length ? recs.map(r => `
    <button class="rec" data-run="${esc(r.runId)}">
      ${r.thumb ? `<img src="${esc(r.thumb)}" alt="">` : `<span class="ph0">${icon('film', 20)}</span>`}
      <span class="meta"><b>${esc(r.title)}</b>
        <span>${esc(r.product || '')}${r.product ? ' · ' : ''}${new Date(r.savedAt).toLocaleString()}</span>
        <span>${esc(r.video || '')} · ${fmtDur(r.totalMs || 0)}${r.cost != null ? ' · ' + fmtMoney(r.cost) : ''}</span></span>
      <span class="tag ${r.complete ? 'scene' : ''}">${r.complete ? t('complete') : t('partial')}</span>
    </button>`).join('') : `<div class="note">${t('noRecordings')}</div>`;
}
// opts (used by the presentation): rec (already loaded), speed, step, waitFirst. Resolves when playback ends.
async function startReplay(runId, opts = {}) {
  if (REPLAY || autoRunning || Object.keys(running).length) return;
  let rec = opts.rec || (SHARE && SHARE.rec && SHARE.rec.runId === runId ? SHARE.rec : null);
  if (!rec) {
    try {
      const r = await fetch(`/canvas/output/${encodeURIComponent(runId)}/run.json`, { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      rec = await r.json();
    } catch (e) { toast(`${t('loadFail')}: ${e.message}`, 'bad'); return; }
  }
  rec = wcSanitizeRecording(rec);
  if (!rec) { toast(t('loadFail'), 'bad'); return; }
  $('#replayModal').hidden = true;
  const speed = opts.speed || $('#replaySpeed').value;
  if (opts.step != null) stepMode = opts.step;
  else {
    stepMode = $('#replayStep').checked;
    lsSet('wc-step', stepMode ? '1' : '0'); lsSet('wc-replay-speed', speed);
  }
  REPLAY = { rec, speed, live: S, title: rec.concept?.data?.title || rec.brief?.product || runId };
  S = freshState(rec); S.runId = rec.runId || runId;
  $('#drawer').hidden = true; drawerNode = null;
  buildAll(); fitAll(true);
  return runReplay(opts);
}
async function runReplay(opts = {}) {
  const rec = REPLAY.rec;
  const ctl = new AbortController();
  replayCtl = ctl;
  autoRunning = true; updateChrome();
  const order = ORDER.slice(1).filter(id => rec[id] && ['done', 'skipped', 'error'].includes(rec[id].status));
  REPLAY.order = order;
  const seek = opts.seek;   // pause before this index; earlier steps fast-forward instantly
  try {
    for (let i = 0; i < order.length; i++) {
      REPLAY.stepIdx = i;
      const instant = seek != null && i < seek;
      replaySkipping = instant || replaySkipAll;
      if (i === 0 && opts.waitFirst && !instant) focusNode('brief', true);
      if ((i > 0 || opts.waitFirst || (seek != null && i === seek)) && stepMode && !instant && !replaySkipAll && !replaySkipWait) await waitNext(order[i]);
      replaySkipWait = false;
      setRunText(order[i]);
      await REPLAYERS[order[i]](rec);
    }
    toast(t('replayDone'), 'ok');
  } catch (e) { if (e.name !== 'AbortError') toast(e.message, 'bad'); }
  finally {
    // Only reset shared replay state if a newer seek/replay has not taken over the controller.
    if (replayCtl === ctl) { autoRunning = false; pendingNext = null; TIME_SCALE = 1; replaySkipping = false; replaySkipAll = false; replaySkipWait = false; if (REPLAY) { setRunText(); updateChrome(); } }
  }
}
function exitReplay() {
  if (!REPLAY) return;
  replayCtl?.abort();
  if (pendingNext) { const p = pendingNext; pendingNext = null; p.reject(abortError()); }
  S = REPLAY.live; REPLAY = null; TIME_SCALE = 1; autoRunning = false;
  replaySkipping = false; replaySkipAll = false; replaySkipWait = false; replaySkipWaits.clear();
  $('#drawer').hidden = true; drawerNode = null;
  buildAll(); fitAll(true);
}
async function replayNode(id, rec, body) {
  const f = replayFactor(id, rec), n = S[id], r = rec[id] || {};
  TIME_SCALE = f;
  Object.assign(n, { status: 'running', startedAt: Date.now(), finishedAt: null, error: null });
  S.calls[id] = (rec.calls?.[id] || []).map(c => ({ ...c, status: null, res: null, ms: null }));
  refreshLog(id); renderNode(id); updateChrome(); if (followOn) focusNode(id, true);
  emit('wc:node', { id });
  const t0 = Date.now();
  await body(f, r);
  const left = (nodeMs(r) || 0) / f - (Date.now() - t0);   // keep the node's overall (scaled) length
  if (left > 0) await sleep(left, replayCtl.signal);
  Object.assign(n, { status: r.status === 'running' ? 'error' : r.status, error: r.error || null, startedAt: r.startedAt, finishedAt: r.finishedAt });
  S.calls[id] = rec.calls?.[id] || [];
  refreshLog(id); renderNode(id); renderNode('final', true); updateChrome();
}
async function streamReplay(id, text, ms) {
  const wait = Math.min(ms * 0.2, 2500);
  await sleep(wait, replayCtl.signal);
  const span = Math.max(800, ms - wait), steps = Math.max(8, Math.min(300, Math.floor(span / 40)));
  for (let k = 1; k <= steps; k++) {
    liveUpdate(id, text.slice(0, Math.round(text.length * k / steps)), 0);
    await sleep(span / steps, replayCtl.signal);
  }
}
async function replayItems(r, items, live, render, runSt, f) {
  const t0 = r.startedAt || 0;
  await Promise.all(items.map(async (ri, i) => {
    const h = live(i);
    if (!ri || !ri.startedAt || ['pass', 'idle'].includes(ri.status)) { Object.assign(h, ri || {}); render(i); return; }
    await rsleep(ri.startedAt - t0, f);
    Object.assign(h, { status: runSt, startedAt: Date.now(), finishedAt: null, prompt: ri.prompt, map: ri.map, model: ri.model, dur: ri.dur });
    render(i);
    await rsleep((ri.finishedAt || ri.startedAt) - ri.startedAt, f);
    Object.assign(h, ri);
    render(i);
  }));
}
const REPLAYERS = {
  concept: rec => replayNode('concept', rec, async (f, r) => {
    Object.assign(S.concept, { prompt: r.prompt, raw: '' }); renderNode('concept');
    await streamReplay('concept', r.raw || '', (nodeMs(r) || 4000) / f);
    Object.assign(S.concept, { raw: r.raw, data: r.data, usage: r.usage });
    S.assets.items = (rec.assets?.items || []).map(it => ({ id: it.id, name: it.name, kind: it.kind, useProduct: it.useProduct, prompt: it.prompt, status: 'idle' }));
    renderNode('assets');
  }),
  assets: rec => replayNode('assets', rec, async (f, r) => {
    S.assets.items = (r.items || []).map(it => ({ id: it.id, name: it.name, kind: it.kind, useProduct: it.useProduct, prompt: it.prompt, status: 'queued' }));
    renderNode('assets');
    await replayItems(r, r.items || [], i => S.assets.items[i], i => renderAsset(i), 'running', f);
  }),
  story: rec => replayNode('story', rec, async (f, r) => {
    Object.assign(S.story, { prompt: r.prompt, raw: '' }); renderNode('story');
    await streamReplay('story', r.raw || '', (nodeMs(r) || 4000) / f);
    Object.assign(S.story, { raw: r.raw, data: r.data, usage: r.usage });
    Object.assign(S.edit, { shotCfg: rec.edit?.shotCfg || [], global: rec.edit?.global || { enabled: false, instruction: '' } });
    renderNode('video'); renderNode('edit');
  }),
  video: rec => replayNode('video', rec, async (f, r) => {
    S.video.ran = r.ran || { mode: r.mode, model: r.model, res: r.resolution };
    if (S.video.ran.mode === 'single') {
      S.video.take = { status: 'idle' }; renderNode('video');
      if (r.take) await replayItems(r, [r.take], () => S.video.take, () => renderTake(), 'RUNNING', f);
    } else {
      S.video.shots = (r.shots || []).map(sh => ({ id: sh.id, status: 'idle' })); renderNode('video');
      await replayItems(r, r.shots || [], i => S.video.shots[i], i => renderShot(i), 'RUNNING', f);
    }
  }),
  edit: rec => replayNode('edit', rec, async (f, r) => {
    if (r.status === 'skipped') return;
    S.edit.units = (r.units || []).map(u => ({ ...u, status: u.status === 'pass' ? 'pass' : 'idle', local: null, remoteUrl: null, startedAt: null, finishedAt: null, error: null }));
    renderNode('edit');
    await replayItems(r, r.units || [], i => S.edit.units[i], i => renderEditUnit(i), 'RUNNING', f);
  }),
  final: rec => replayNode('final', rec, async (f, r) => {
    S.final.clips = r.clips || []; S.final.joins = r.joins || []; renderNode('final');
    await rsleep(nodeMs(r) || 2000, f);
    S.final.result = r.result;
  }),
};

/* =====================================================================
   Rendering helpers
   ===================================================================== */
const uiOpen = new Set((() => { try { return JSON.parse(lsGet('wc-open') || '[]'); } catch { return []; } })());
function det(key, summaryHtml, bodyHtml, cls = 'box') {
  return `<details class="${cls}" data-key="${key}" ${uiOpen.has(key) ? 'open' : ''}><summary>${summaryHtml}</summary><div class="${cls === 'cfg' ? 'cfg-body' : 'box-body'}">${bodyHtml}</div></details>`;
}
function cfgBlock(id, body) { return det('cfg-' + id, `${icon('target', 13)} ${t('config')} <span class="cfg-sum">${esc(headerModel(id))}</span>`, body, 'cfg'); }
function selField(label, bind, options, value, refresh, num) {
  const norm = options.map(o => Array.isArray(o) ? o : [o, o]);
  if (!norm.some(([v]) => String(v) === String(value))) norm.unshift([value, value]);
  const opts = norm.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('');
  return `<div class="field"><label>${label}</label><select data-bind="${bind}" ${refresh ? `data-refresh="${refresh}"` : ''} ${num ? 'data-type="num"' : ''}>${opts}</select></div>`;
}
const customModels = kind => { try { return JSON.parse(lsGet('wc-custom-' + kind) || '[]'); } catch { return []; } };
function modelLabel(kind, id) {
  const p = price(id), parts = [];
  if (kind === 'video' && VMODELS[id]) parts.push(`≤${VMODELS[id].maxDur}s`);
  if (kind === 'edit' && EMODELS[id]) parts.push(`≤${EMODELS[id].maxIn}s`);
  if (p) {
    if (kind === 'llm' && p.in != null) parts.push(`$${p.in} / $${p.out ?? '?'} per 1M`);
    if (kind === 'img' && p.img != null) parts.push(`$${p.img}/img`);
    if ((kind === 'video' || kind === 'edit') && p.v720 != null) parts.push(`$${p.v720}/s @720P`);
  }
  let s = id + (parts.length ? ': ' + parts.join(' · ') : '');
  if (CATALOG && !CATALOG.models[id]) s += `  (${t('notInWorkspace')})`;
  return s;
}
// model dropdown: curated list + any custom IDs typed in + "custom…" entry
function modelSelect(label, bind, kind, list, value, refresh) {
  const ids = [...new Set([...list, ...customModels(kind), value].filter(Boolean))];
  const opts = ids.map(id => `<option value="${esc(id)}" ${id === value ? 'selected' : ''}>${esc(modelLabel(kind, id))}</option>`).join('')
    + `<option value="__custom__">${esc(t('custom'))}</option>`;
  return `<div class="field"><label>${label}</label><select data-bind="${bind}" data-kind="${kind}" data-refresh="${refresh}">${opts}</select></div>`;
}
function checkField(label, bind, value, refresh) {
  return `<label class="check"><input type="checkbox" data-bind="${bind}" ${value ? 'checked' : ''} ${refresh ? `data-refresh="${refresh}"` : ''}><span>${label}</span></label>`;
}
function rangeField(label, bind, value) {
  return `<div class="field"><label>${label} · <span class="mono" data-show="${bind}">${Number(value).toFixed(1)}</span></label><input type="range" min="0" max="1.5" step="0.1" value="${esc(value)}" data-bind="${bind}" data-type="num"></div>`;
}
function promptBlock(id, parts) {
  const body = parts.map(([k, v]) => `<div class="lbl">${esc(k)}</div><pre>${esc(v)}</pre>`).join('');
  return det('prompt-' + id, `${icon('arrow', 13)} ${t('promptSent')}`, body);
}
function liveBlock(id, text, isLive) {
  return `<div><div class="live-meta"><span class="sec-title" style="flex:none">${t('liveOut')}</span><span id="livemeta-${id}">${isLive ? t('waiting') : ''}</span></div><pre class="live ${isLive ? 'caret' : ''}" id="live-${id}">${esc(text)}</pre></div>`;
}
function liveUpdate(id, text, rlen) {
  const pre = $('#live-' + id), meta = $('#livemeta-' + id);
  S[id].raw = text;
  if (pre) { pre.textContent = text; pre.scrollTop = pre.scrollHeight; }
  if (meta) meta.textContent = text ? t('streaming', { n: text.length }) : (rlen ? t('reasoning', { n: rlen }) : t('waiting'));
}
const errBlock = msg => msg ? `<div class="err">${esc(msg)}</div>` : '';
const imgSrc = it => it?.local ? mediaUrl(it.local, it.finishedAt) : (it?.url || '');
const vidSrc = (h, frag) => (h?.local || h?.remoteUrl) ? mediaUrl(h.local || h.remoteUrl, h.finishedAt, frag) : '';
function assetChip(id) {
  const a = S.assets.items.find(x => x.id === id);
  if (!a) return `<span class="chip"><span class="id">${esc(id)}</span></span>`;
  return `<span class="chip">${imgSrc(a) ? `<img src="${esc(imgSrc(a))}" alt="">` : '<span class="id"></span>'}<span class="id" style="padding:0">${esc(a.id)}</span>${esc(a.name)}</span>`;
}
const isActive = st => ['SUBMITTING', 'PENDING', 'RUNNING', 'SUCCEEDED', 'UPLOADING', 'SPLITTING', 'running', 'queued'].includes(st);
function taskStat(st) {
  const cls = st === 'done' ? 'ok' : ['error', 'FAILED'].includes(st) ? 'bad' : isActive(st) ? 'run' : '';
  return `<span class="tstat ${cls}">${esc(t('t_' + (st || 'idle')))}</span>`;
}
function elapsed(startedAt, finishedAt, active) {
  if (!startedAt) return '';
  if (active) return `<span class="elapsed" data-since="${esc(startedAt)}" data-scale="${TIME_SCALE}">${fmtDur(Date.now() - startedAt)}</span>`;
  return finishedAt ? `<span class="elapsed">${fmtDur(finishedAt - startedAt)}</span>` : '';
}
const ratioCss = () => { const r = String(S.brief.ratio); return /^\d{1,2}:\d{1,2}$/.test(r) ? r.replace(':', '/') : '9/16'; };
function videoState(h, iconName = 'film') {
  if (isActive(h.status)) return `<div class="shimmer"></div><div class="state"><div class="spinner"></div>${taskStat(h.status)}${elapsed(h.startedAt, null, true)}</div>`;
  if (h.status === 'error') return `<div class="state" style="color:var(--err);font-size:10.5px">${esc(h.error || t('t_error'))}</div>`;
  if (h.status === 'pass') return `<div class="state">${t('t_pass')}</div>`;
  return `<div class="state">${icon(iconName, 22)}${h.status === 'idle' || !h.status ? t('notGenerated') : ''}</div>`;
}

/* =====================================================================
   Node renderers
   ===================================================================== */
const RENDER = {};

RENDER.brief = () => {
  const b = S.brief, f = fmtSpec(), locked = !!REPLAY;
  const thumbs = b.images.map((im, i) => `<div class="ph"><img src="${esc(im.dataUrl)}" alt="" data-act="zoom" data-src="${i}">${locked ? '' : `<button class="x" data-act="rm-photo" data-i="${i}" title="remove">${icon('x', 12)}</button>`}</div>`).join('');
  const add = b.images.length < 3 && !locked ? `<div class="ph add" data-act="pick-photo">${icon('upload', 20)}<span style="white-space:pre-line">${t('dropHint')}</span></div>` : '';
  const dis = locked ? 'disabled' : '';
  return `
    <div class="field"><label>${t('photos')}</label><div class="drop" id="drop">${thumbs}${add}</div></div>
    <div class="field"><label>${t('productName')}</label><input type="text" data-bind="brief.product" value="${esc(b.product)}" placeholder="${esc(t('productNamePh'))}" ${dis}></div>
    <div class="field"><label>${t('direction')}</label><textarea rows="5" data-bind="brief.direction" placeholder="${esc(t('directionPh'))}" ${dis}>${esc(b.direction)}</textarea></div>
    <div class="row">
      ${selField(t('ratio'), 'brief.ratio', ['9:16', '16:9', '1:1'], b.ratio, 'brief,video,final')}
      ${selField(t('shotsN'), 'brief.shots', [2, 3, 4, 5, 6].map(n => [n, String(n)]), b.shots, 'brief', true)}
      ${selField(t('shotDur'), 'brief.shotDur', [4, 5, 6, 8, 10, 15].map(n => [n, t('sec', { n })]), b.shotDur, 'brief', true)}
    </div>
    <div class="total">${icon('clapper', 14)} <span>${t('totalLen', { total: f.total, n: f.shots, d: f.dur })}</span></div>
    ${S.video.mode === 'single' && f.total > vmodel(S.video.model).maxDur ? `<div class="warnbox">${t('singleTooLong', { max: vmodel(S.video.model).maxDur, total: f.total })}</div>` : ''}`;
};

RENDER.concept = () => {
  const c = S.concept, b = S.brief, isLive = isRunning('concept');
  let h = `<div class="inputs"><div class="sec-title">${t('inputs')}</div>
    <div class="thumbs">${b.images.map(im => `<img src="${esc(im.dataUrl)}" alt="">`).join('') || '<span class="note">' + t('notGenerated') + '</span>'}</div>
    <div class="quote">${esc(b.direction) || t('notGenerated')}</div></div>`;
  h += cfgBlock('concept', modelSelect(t('model'), 'concept.model', 'llm', MODELS.vlm, c.model, 'concept') + rangeField(t('temperature'), 'concept.temperature', c.temperature));
  if (c.prompt) h += promptBlock('concept', [['system', c.prompt.system], ['user', c.prompt.user + (c.prompt.images ? `\n\n+ ${c.prompt.images} image(s) (base64)` : '')]]);
  if (isLive) h += liveBlock('concept', c.raw, true);
  if (c.data && !isLive) {
    const d = c.data;
    h += `<div class="sec-title">${t('liveOut')}</div>
      <div class="concept-title">${esc(d.title)}</div>
      <div class="concept-log">${esc(d.logline)}</div>
      <dl class="kv">
        ${d.target ? `<dt>${t('target')}</dt><dd>${esc(d.target)}</dd>` : ''}
        ${d.mood ? `<dt>${t('mood')}</dt><dd>${esc(d.mood)}</dd>` : ''}
        ${d.music ? `<dt>${t('music')}</dt><dd>${esc(d.music)}</dd>` : ''}
        ${Array.isArray(d.palette) ? `<dt>${t('palette')}</dt><dd><div class="swatches">${d.palette.filter(p => /^#[0-9a-fA-F]{3,8}$/.test(p)).map(p => `<span style="background:${esc(p)}" title="${esc(p)}"></span>`).join('')}</div></dd>` : ''}
        ${d.product_description ? `<dt>${t('productAnalysis')}</dt><dd>${esc(d.product_description)}</dd>` : ''}
      </dl>
      <div class="sec-title">${t('assetPlan')}</div>
      <div class="plan">${d.assets.map(a => `<div class="plan-item"><span class="id">${esc(a.id)}</span><span class="tag ${esc(a.kind)}">${esc(t('kind_' + a.kind))}</span><span>${esc(a.name)}</span></div>`).join('')}</div>`;
    h += det('raw-concept', `${icon('code', 13)} ${t('rawOut')}`, `<pre>${hlJSON(d)}</pre>`);
  } else if (!isLive && c.raw) h += liveBlock('concept', c.raw, false);
  return h + errBlock(c.error);
};

function assetCardInner(i) {
  const A = S.assets, it = A.items[i];
  const useEdit = it.useProduct && S.brief.images.length > 0;
  const model = it.model || (useEdit ? A.editModel : A.genModel);
  let media;
  if (it.status === 'done' && imgSrc(it)) media = `<img src="${esc(imgSrc(it))}" alt="" data-act="zoom-url" data-src="${esc(imgSrc(it))}">`;
  else if (isActive(it.status)) media = `<div class="shimmer"></div><div class="state"><div class="spinner"></div>${t('generating')} ${elapsed(it.startedAt, null, true)}</div>`;
  else if (it.status === 'error') media = `<div class="state" style="color:var(--err)">${esc(it.error || t('t_error'))}</div>`;
  else media = `<div class="state">${useEdit ? `<img src="${esc(S.brief.images[0].dataUrl)}" style="width:56px;height:56px;border-radius:8px;object-fit:cover;opacity:.5" alt="">` : icon('image', 28)}${t('notGenerated')}</div>`;
  const busy = isRunning('assets');
  return `<div class="amedia">${media}</div>
    <div class="ameta">
      <div class="nm"><span class="tag ${esc(it.kind)}">${esc(it.id)} · ${esc(t('kind_' + it.kind))}</span><span>${esc(it.name)}</span></div>
      <div class="src">${useEdit ? t('fromPhoto') : t('fromText')} · ${esc(model)} ${elapsed(it.startedAt, it.finishedAt, false)}</div>
      ${det(`aprompt-${i}`, t('prompt'), `<textarea rows="4" data-bind="assets.items.${i}.prompt" ${busy || REPLAY ? 'disabled' : ''}>${esc(it.prompt)}</textarea>`)}
      ${REPLAY ? '' : `<button class="btn sm" data-act="regen" data-i="${i}" ${busy || !canAct() ? 'disabled' : ''}>${icon('refresh', 13)} ${t('regen')}</button>`}
    </div>`;
}
function renderAsset(i) { const el = $('#acard-' + i); if (el) el.innerHTML = assetCardInner(i); else renderNode('assets'); }
RENDER.assets = () => {
  const A = S.assets, c = S.concept.data;
  let h = `<div class="inputs"><div class="sec-title">${t('inputs')}</div>${c ? `<div class="quote">${esc(c.title)}: ${esc(c.logline)}</div>` : '<span class="note">' + t('notGenerated') + '</span>'}</div>`;
  h += cfgBlock('assets', modelSelect(t('editModel'), 'assets.editModel', 'img', MODELS.iedit, A.editModel, 'assets') + modelSelect(t('genModel'), 'assets.genModel', 'img', MODELS.igen, A.genModel, 'assets') + selField(t('imgSize'), 'assets.size', SIZES, A.size) + checkField(t('promptExtend'), 'assets.promptExtend', A.promptExtend));
  if (A.items.length) h += `<div class="agrid">${A.items.map((_, i) => `<div class="acard" id="acard-${i}">${assetCardInner(i)}</div>`).join('')}</div>`;
  return h + errBlock(A.error);
};

RENDER.story = () => {
  const st = S.story, isLive = isRunning('story');
  const done = S.assets.items.filter(a => a.status === 'done');
  let h = `<div class="inputs"><div class="sec-title">${t('inputs')}</div><div class="chips">${done.map(a => assetChip(a.id)).join('') || '<span class="note">' + t('notGenerated') + '</span>'}</div></div>`;
  h += cfgBlock('story', modelSelect(t('model'), 'story.model', 'llm', MODELS.llm, st.model, 'story') + rangeField(t('temperature'), 'story.temperature', st.temperature));
  if (st.prompt) h += promptBlock('story', [['system', st.prompt.system], ['user', st.prompt.user]]);
  if (isLive) h += liveBlock('story', st.raw, true);
  if (st.data && !isLive) {
    const busy = isRunning('video') || !!REPLAY;
    h += st.data.shots.map((s, i) => `<div class="shot">
        <div class="shot-head"><span class="shot-no">#${esc(s.id)}</span><b>${esc(s.title)}</b><span class="elapsed">${t('sec', { n: s.duration })}</span></div>
        <div class="chips">${s.refs.map(assetChip).join('')}</div>
        <div class="field"><label>${t('videoPrompt')}</label><textarea rows="5" data-bind="story.data.shots.${i}.prompt" ${busy ? 'disabled' : ''}>${esc(s.prompt)}</textarea></div>
        <dl class="kv small">
          ${s.camera ? `<dt>${t('camera')}</dt><dd>${esc(s.camera)}</dd>` : ''}
          ${s.sound ? `<dt>${t('sound')}</dt><dd>${esc(s.sound)}</dd>` : ''}
          ${s.edit ? `<dt>${t('editSuggest')}</dt><dd>${esc(s.edit)}</dd>` : ''}
        </dl></div>`).join('');
    h += `<dl class="kv">${st.data.music ? `<dt>${t('musicBed')}</dt><dd>${esc(st.data.music)}</dd>` : ''}${st.data.global_edit ? `<dt>${t('editSuggest')}</dt><dd>${esc(st.data.global_edit)}</dd>` : ''}${st.data.cta ? `<dt>${t('cta')}</dt><dd><b>${esc(st.data.cta)}</b></dd>` : ''}</dl>`;
    h += det('raw-story', `${icon('code', 13)} ${t('rawOut')}`, `<pre>${hlJSON(st.data)}</pre>`);
  } else if (!isLive && st.raw) h += liveBlock('story', st.raw, false);
  return h + errBlock(st.error);
};

function mappingHtml(map) {
  return map ? `<div class="mapping">${Object.entries(map).map(([k, v]) => `<span><b>${esc(k === 'P' ? 'photo' : k)}</b> → ${esc(v)}</span>`).join('')}</div>` : '';
}
function promptDetails(key, h) {
  if (!h.prompt) return '';
  return det(key, t('sentPrompt'), `<pre>${esc(h.prompt)}</pre>${h.actualPrompt && h.actualPrompt !== h.prompt ? `<div class="lbl">${t('actualPrompt')}</div><pre>${esc(h.actualPrompt)}</pre>` : ''}${h.taskId ? `<div class="src">${t('taskId')}: ${esc(h.taskId)}</div>` : ''}`);
}
function takeInner() {
  const V = S.video, tk = V.take || { status: 'idle' }, shots = S.story.data?.shots || [];
  const src = vidSrc(tk);
  const media = tk.status === 'done' && src ? `<video src="${esc(src)}" controls playsinline preload="metadata"></video>` : videoState(tk);
  let acc = 0;
  const total = shots.reduce((a, s) => a + Number(s.duration), 0);
  const bar = shots.length ? `<div class="shotbar">${shots.map(s => { const a = acc; acc += Number(s.duration); return `<div style="flex:${Number(s.duration) || 0}" title="${esc(s.title)}"><b>#${esc(s.id)}</b><span>${a}–${acc}s</span></div>`; }).join('')}</div>` : '';
  const canRetry = tk.status === 'error' && !isRunning('video') && canAct();
  return `<div class="vmedia" style="aspect-ratio:${ratioCss()}">${media}</div>
    <div class="take-side">
      <div class="top"><b>${t('take')}</b>${taskStat(tk.status)}</div>
      <div class="src">${esc(tk.model || V.model)} · ${t('takeInfo', { n: shots.length, total })} ${elapsed(tk.startedAt, tk.finishedAt, false)}</div>
      ${bar}${mappingHtml(tk.map)}${promptDetails('vprompt-take', tk)}
      ${canRetry ? `<button class="btn sm" data-act="retry-take">${icon('refresh', 13)} ${t('retry')}</button>` : ''}
    </div>`;
}
function renderTake() { const el = $('#take'); if (el) el.innerHTML = takeInner(); else renderNode('video'); }
function shotCardInner(i) {
  const sh = S.video.shots[i] || { status: 'idle' }, spec = S.story.data?.shots?.[i] || { id: i + 1 };
  const src = vidSrc(sh);
  const media = sh.status === 'done' && src ? `<video src="${esc(src)}" controls playsinline preload="metadata" loop></video>` : videoState(sh);
  const canRetry = sh.status === 'error' && !isRunning('video') && canAct();
  return `<div class="vmedia" style="aspect-ratio:${ratioCss()}">${media}</div>
    <div class="vmeta">
      <div class="top"><b>${t('shot', { n: spec.id })}</b>${taskStat(sh.status)}</div>
      ${elapsed(sh.startedAt, sh.finishedAt, false) ? `<div class="src">${esc(sh.model || S.video.model)} · ${elapsed(sh.startedAt, sh.finishedAt, false)}</div>` : ''}
      ${mappingHtml(sh.map)}${promptDetails(`vprompt-${i}`, sh)}
      ${canRetry ? `<button class="btn sm" data-act="retry-shot" data-i="${i}">${icon('refresh', 13)} ${t('retry')}</button>` : ''}
    </div>`;
}
function renderShot(i) { const el = $('#vcard-' + i); if (el) el.innerHTML = shotCardInner(i); else renderNode('video'); }
RENDER.video = () => {
  const V = S.video, m = vmodel(V.model), shots = S.story.data?.shots || [];
  let h = `<div class="inputs"><div class="sec-title">${t('inputs')}</div>${shots.length ? shots.map(s => `<div class="note"><b>#${esc(s.id)}</b> ${esc(s.title)} · ${esc((s.refs || []).join(', '))} · ${t('sec', { n: s.duration })}</div>`).join('') : '<span class="note">' + t('notGenerated') + '</span>'}</div>`;
  h += cfgBlock('video',
    modelSelect(t('model'), 'video.model', 'video', Object.keys(VMODELS), V.model, 'video,brief,edit,final') +
    selField(t('mode'), 'video.mode', [['single', t('modeSingle') + (m.single ? '' : ` (${t('modeSingleNA')})`)], ['shots', t('modeShots')]], V.mode, 'video,brief,edit,final') +
    `<div class="row">${selField(t('resolution'), 'video.resolution', m.res, V.resolution)}<div class="field"><label>${t('seed')}</label><input type="number" data-bind="video.seed" value="${esc(V.seed)}" placeholder="random"></div></div>` +
    (m.family === 'wan3' ? checkField(t('audioGen'), 'video.audio', V.audio) : '') +
    checkField(t('promptExtend'), 'video.promptExtend', V.promptExtend) + checkField(t('includeProduct'), 'video.includeProduct', V.includeProduct));
  if (vMode() === 'single') {
    if (shots.length || V.take) h += `<div class="take ${S.brief.ratio === '9:16' ? '' : 'wide'}" id="take">${takeInner()}</div>`;
  } else {
    const n = Math.max(shots.length, V.shots.length);
    if (n) h += `<div class="vgrid" style="--cols:${S.brief.ratio === '16:9' ? 1 : Math.min(n, 3)}">${Array.from({ length: n }, (_, i) => `<div class="vcard" id="vcard-${i}">${shotCardInner(i)}</div>`).join('')}</div>`;
  }
  return h + errBlock(V.error);
};

function afterMedia(u) {
  const src = vidSrc(u);
  if (u.status === 'done' && src) return `<video src="${esc(src)}" playsinline preload="metadata" controls></video>`;
  return videoState(u, 'wand');
}
// single take: one row per segment, "before" plays that slice of the take
function unitRowInner(u, i) {
  const tk = S.video.take;
  const before = tk && vidSrc(tk) ? `<video src="${esc(vidSrc(tk, `#t=${u.start},${u.start + u.duration}`))}" muted playsinline preload="metadata" controls></video>` : `<div class="state">${icon('film', 18)}</div>`;
  const canRetry = u.status === 'error' && !isRunning('edit') && canAct();
  return `<div class="shot-head"><span class="shot-no">${i + 1}</span><b>${esc(unitLabel(u))}</b><span class="src">${esc(shotsLabel(u))}</span>${taskStat(u.status)}</div>
    <div class="ba">
      <div><div class="vmedia" style="aspect-ratio:${ratioCss()}">${before}</div><div class="cap">${t('before')}</div></div>
      <span class="arrow">${icon('arrow', 16)}</span>
      <div><div class="vmedia" style="aspect-ratio:${ratioCss()}">${afterMedia(u)}</div><div class="cap">${t('after')} ${elapsed(u.startedAt, u.finishedAt, false)}</div></div>
    </div>
    ${canRetry ? `<button class="btn sm" data-act="retry-edit" data-i="${i}">${icon('refresh', 13)} ${t('retry')}</button>` : ''}`;
}
// shot by shot: one row per shot with its own instruction
function shotEditInner(i) {
  const E = S.edit, spec = S.story.data.shots[i], v = S.video.shots[i] || {};
  const cfg = E.shotCfg[i] || (E.shotCfg[i] = { enabled: false, instruction: '' });
  const units = editRows().map((u, k) => [u, k]).filter(([u]) => u.shot === i);
  const st = units.length === 1 ? units[0][0].status
    : units.every(([u]) => u.status === 'done') ? 'done' : units.some(([u]) => isActive(u.status)) ? 'RUNNING' : (units.find(([u]) => u.status === 'error') ? 'error' : units[0]?.[0].status);
  const before = vidSrc(v) ? `<video src="${esc(vidSrc(v))}" muted playsinline preload="metadata" controls></video>` : `<div class="state">${icon('film', 18)}</div>`;
  const after = units.length === 1 ? afterMedia(units[0][0]) : `<div class="state">${units.map(([u]) => taskStat(u.status)).join('')}</div>`;
  const busy = isRunning('edit') || !!REPLAY;
  const errIdx = units.find(([u]) => u.status === 'error')?.[1];
  return `<div class="shot-head"><span class="shot-no">#${esc(spec.id)}</span><b>${esc(spec.title)}</b>${taskStat(st)}</div>
    <div class="ba">
      <div><div class="vmedia" style="aspect-ratio:${ratioCss()}">${before}</div><div class="cap">${t('before')}</div></div>
      <span class="arrow">${icon('arrow', 16)}</span>
      <div><div class="vmedia" style="aspect-ratio:${ratioCss()}">${after}</div><div class="cap">${t('after')}</div></div>
    </div>
    ${checkField(t('editThisShot'), `edit.shotCfg.${i}.enabled`, cfg.enabled, 'edit')}
    ${cfg.enabled ? `<textarea rows="2" data-bind="edit.shotCfg.${i}.instruction" placeholder="${esc(t('editInstrPh'))}" ${busy ? 'disabled' : ''}>${esc(cfg.instruction)}</textarea>` : ''}
    ${errIdx != null && !busy && canAct() ? `<button class="btn sm" data-act="retry-edit" data-i="${errIdx}">${icon('refresh', 13)} ${t('retry')}</button>` : ''}`;
}
function renderEditUnit(i) {
  const u = S.edit.units[i];
  if (!u) return renderNode('edit');
  const el = u.src === 'take' ? $('#eunit-' + i) : $('#eshot-' + u.shot);
  if (!el) return renderNode('edit');
  el.innerHTML = u.src === 'take' ? unitRowInner(u, i) : shotEditInner(u.shot);
}
RENDER.edit = () => {
  const E = S.edit, em = emodel(E.model), shots = S.story.data?.shots || [], busy = isRunning('edit') || !!REPLAY;
  let h = `<div class="switch"><span>${t('editEnabled')}</span><input type="checkbox" data-bind="edit.enabled" data-refresh="edit" ${E.enabled ? 'checked' : ''} ${REPLAY ? 'disabled' : ''}></div>`;
  if (!E.enabled) return h + `<div class="note">${t('editOff')}</div>` + errBlock(E.error);
  h += cfgBlock('edit', modelSelect(t('model'), 'edit.model', 'edit', Object.keys(EMODELS), E.model, 'edit') +
    `<div class="row">${selField(t('resolution'), 'edit.resolution', em.res, E.resolution)}${em.audioSetting ? selField(t('audio'), 'edit.audio', [['origin', t('audioOrigin')], ['auto', t('audioAuto')]], E.audio) : ''}</div>` +
    (em.extend ? checkField(t('promptExtend'), 'edit.promptExtend', E.promptExtend) : ''));
  if (!shots.length) return h + errBlock(E.error);
  if (vMode() === 'single') {
    const rows = editRows();
    h += `${checkField(t('editGlobalOn'), 'edit.global.enabled', E.global.enabled, 'edit')}
      <div class="field"><label>${t('editGlobal')}</label><textarea rows="2" data-bind="edit.global.instruction" data-refresh="edit" placeholder="${esc(t('editInstrPh'))}" ${busy ? 'disabled' : ''}>${esc(E.global.instruction)}</textarea></div>`;
    if (rows.length > 1) h += `<div class="note">${t('segPlan', { model: E.model, max: em.maxIn, k: rows.length })}</div>`;
    h += rows.map((u, i) => `<div class="erow" id="eunit-${i}">${unitRowInner(u, i)}</div>`).join('');
  } else {
    h += shots.map((_, i) => `<div class="erow" id="eshot-${i}">${shotEditInner(i)}</div>`).join('');
  }
  return h + errBlock(E.error);
};

function summaryBlock() {
  const rows = summaryRows();
  if (!rows.length) return '';
  const tot = summaryTotals(rows);
  return `<div class="sec-title">${t('summary')}</div>
    <table class="sum"><thead><tr><th>${t('sumStep')}</th><th class="num">${t('sumTime')}</th><th>${t('sumOut')}</th><th class="num">${t('sumCost')}</th></tr></thead>
    <tbody>${rows.map(r => `<tr><td><b>${esc(t('n_' + r.id))}</b><span>${esc(r.model)}</span></td><td class="num">${r.ms != null ? fmtDur(r.ms) : t('na')}</td><td>${esc(r.out)}${r.sub ? `<span>${esc(r.sub)}</span>` : ''}</td><td class="num">${fmtMoney(r.cost)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td>${t('sumTotal')}</td><td class="num">${fmtDur(tot.ms)}</td><td></td><td class="num">${tot.known || tot.cost == null ? '' : '≥ '}${fmtMoney(tot.cost)}</td></tr></tfoot></table>
    <div class="note">${t('sumNote')}</div>`;
}
RENDER.final = () => {
  const F = S.final, single = vMode() === 'single';
  let h = '';
  if (SERVER.checked && SERVER.ok && SERVER.ffmpegUnavailable) {
    h += `<div class="warnbox">Video editing (split/merge) is not available on this hosted deployment — ffmpeg cannot run on Cloudflare Workers. Recorded demos still play.</div>`;
  } else if (SERVER.checked && SERVER.ok && !SERVER.ffmpeg) {
    h += `<div class="warnbox">${t('ffmpegMissing')}</div>
      <div class="cmd"><code>brew install ffmpeg</code><button class="btn sm" data-act="copy" data-text="brew install ffmpeg">${t('copy')}</button></div>`;
  } else if (SERVER.ffmpeg) h += `<div class="note">${icon('target', 12)} ${t('ffmpegOk')}</div>`;
  h += cfgBlock('final',
    selField(t('transition'), 'final.transition', TRANSITIONS.map(x => [x, t('tr_' + x)]), F.transition, 'final') +
    selField(t('fadeLen'), 'final.fade', [[0.3, '0.3s'], [0.5, '0.5s'], [0.8, '0.8s'], [1, '1.0s']], F.fade, 'final', true) +
    (single ? `<div class="note">${t('trSingleNote')}</div>` : ''));
  const plan = F.result && F.clips?.length ? { clips: F.clips, joins: F.joins || [] } : (S.video.status === 'done' ? finalPlan() : { clips: [], joins: [] });
  if (plan.clips.length) {
    const joins = plan.joins;
    h += `<div class="sec-title">${t('timeline')}</div><div class="timeline">${plan.clips.map((c, k) => `${k ? `<span class="join ${esc(joins[k - 1] || '')}" title="${esc(joins[k - 1] || '')}">${joins[k - 1] === 'fade' ? '◆' : '│'}</span>` : ''}<div class="clip ${c.edited ? 'ed' : ''}" style="flex:${Number(c.dur) || 1}"><b>${esc(c.label)}</b><span>${c.edited ? t('edited') : t('original')} · ${t('sec', { n: c.dur })}</span></div>`).join('')}</div>`;
  }
  if (F.result) {
    const r = F.result, dur = parseFloat(r.duration);
    h += `<div class="final-player"><video src="${esc(mediaUrl(r.path, F.finishedAt))}" controls playsinline preload="metadata"></video></div>
      <dl class="kv small"><dt>${t('run')}</dt><dd class="mono">${esc(S.runId)}</dd>
      <dt>${t('fileInfo')}</dt><dd class="mono">${esc(r.width)}×${esc(r.height)} · ${isNaN(dur) ? '' : dur.toFixed(1) + 's · '}${fmtBytes(r.bytes)}</dd>
      <dt>${t('savedAt')}</dt><dd class="mono" style="word-break:break-all">${esc(r.file)}</dd></dl>
      <a class="btn primary" href="${esc(outUrl(r.path))}" download>${icon('download', 15)} ${t('download')}</a>`;
  } else {
    const [rw, rh] = S.brief.ratio.split(':').map(Number);
    h += `<div class="final-empty" style="aspect-ratio:${ratioCss()};width:min(100%,${Math.round(340 * rw / rh)}px)">${icon('clapper', 28)}<br>${t('finalWaiting')}</div>`;
  }
  h += summaryBlock();
  return h + errBlock(F.error);
};

/* =====================================================================
   Shell, nodes, chrome
   ===================================================================== */
function buildShell() {
  document.body.insertAdjacentHTML('afterbegin', `
<header class="topbar">
  <div class="brand"><div class="logo"><img src="assets/wonderclip-mark.svg" alt="WonderClip"></div><div>
    <div class="brand-name"><img class="wordmark" src="assets/wonderclip-wordmark.svg" alt="WonderClip"> <span>Ad Studio</span>${PRESENTER ? `<em>${SHARE ? 'DEMO' : t('presenterBadge')}</em>` : ''}</div>
    <div class="brand-sub" data-i18n="appSub"></div></div></div>
  <div class="progress"><div class="steps" id="steps"></div><div class="run-text" id="runText"></div></div>
  <div class="actions">
    ${PRESENTER ? '<button class="btn ghost toggle" id="btnStep"></button><button class="btn ghost" id="btnReplay"></button>' : ''}
    <button class="btn primary" id="btnAuto"></button>
    <button class="btn danger" id="btnStop" hidden></button>
    <button class="btn ghost" id="btnReset"></button>
    <a class="btn ghost" id="btnSwitch" href="${PRESENTER ? './' : 'presenter'}"></a>
    <button class="btn ghost" id="btnLang"></button>
    <button class="btn" id="btnSettings"><span class="api-dot" id="apiDot"></span><span class="lbl-hide" data-i18n="apiSettings"></span></button>
  </div>
</header>
<div class="banner" id="banner" hidden></div>
<main id="canvas"><div id="world"><svg id="wires"></svg><div id="labels"></div><div id="nodes"></div></div></main>
<div class="zoombar">
  <button class="btn icon ghost" id="zOut"></button><span class="zoom-val" id="zVal">100%</span><button class="btn icon ghost" id="zIn"></button>
  <span class="sep"></span><button class="btn ghost sm" id="zFit"></button><button class="btn ghost sm toggle" id="zFollow"></button>
</div>
<aside class="drawer" id="drawer" hidden>
  <div class="drawer-head"><h3 id="drawerTitle"></h3><button class="btn icon ghost" id="drawerClose"></button></div>
  <div class="drawer-body" id="drawerBody"></div>
</aside>
<div class="modal" id="modal" hidden><div class="modal-card">
  <div class="modal-head"><h3 data-i18n="apiSettings"></h3><button class="btn icon ghost" id="modalClose"></button></div>
  <div class="modal-body">
    <div class="note" id="credNote"></div>
    <div class="note" data-i18n="keyNote"></div>
    <div class="test-res" id="testRes"></div>
    <div class="field"><label data-i18n="preset"></label><select id="cfgPreset"></select></div>
    <div class="note" data-i18n="presetNote"></div>
  </div>
  <div class="modal-foot"><button class="btn" id="cfgTest" data-i18n="test"></button><span class="grow"></span><button class="btn ghost" id="cfgCancel" data-i18n="cancel"></button><button class="btn primary" id="cfgSave" data-i18n="applyPreset"></button></div>
</div></div>
<div class="modal" id="replayModal" hidden><div class="modal-card wide">
  <div class="modal-head"><h3 data-i18n="replayTitle"></h3><button class="btn icon ghost" id="replayClose"></button></div>
  <div class="modal-body">
    <div class="row" style="align-items:flex-end">
      <div class="field"><label data-i18n="replaySpeed"></label><select id="replaySpeed">
        <option value="present" data-i18n="sp_present"></option><option value="1" data-i18n="sp_1"></option><option value="5" data-i18n="sp_5"></option><option value="20" data-i18n="sp_20"></option>
      </select></div>
      <label class="check" style="padding-bottom:8px"><input type="checkbox" id="replayStep"><span data-i18n="stepMode"></span></label>
    </div>
    <div class="rec-list" id="recList"></div>
    <div class="note" data-i18n="recNote"></div>
  </div>
</div></div>
<div class="lightbox" id="lightbox" hidden></div>
<div id="toasts"></div>
<input type="file" id="photoInput" accept="image/*" multiple hidden>`);
}
function nodeShell(id, idx) {
  const L = LAYOUT[id];
  const execBtn = id !== 'brief' ? `<button class="btn primary exec" id="exec-${id}" data-act="exec" data-node="${id}"></button><button class="btn icon" data-act="log" data-node="${id}" title="${esc(t('apiLog'))}">${icon('code')}<span class="cnt" id="cnt-${id}"></span></button>` : '';
  return `<section class="node k-${KIND[id]}" id="node-${id}" style="left:${L.x}px;top:${L.y}px;width:${L.w}px">
    ${id !== 'brief' ? '<span class="port in"></span>' : ''}${id !== 'final' ? '<span class="port out"></span>' : ''}
    <header class="node-head">
      <span class="node-num">${idx + 1}</span>
      <span class="node-icon">${icon(NODE_ICON[id], 18)}</span>
      <div class="node-titles"><div class="node-title">${t('n_' + id)}</div><div class="node-kind">${t('k_' + id)} <span class="node-model" id="model-${id}"></span></div></div>
      <span class="pill" id="pill-${id}"></span>
    </header>
    <p class="node-desc">${t('d_' + id)}</p>
    <div class="node-body" id="body-${id}"></div>
    <footer class="node-foot">
      <div class="reason" id="reason-${id}"></div>
      <div class="foot-row">${execBtn}<button class="btn icon" data-act="focus" data-node="${id}" title="${esc(t('focus'))}">${icon('focus')}</button></div>
    </footer>
  </section>`;
}
const ro = new ResizeObserver(() => requestAnimationFrame(drawWires));
function buildAll() {
  ro.disconnect();
  $('#nodes').innerHTML = ORDER.map(nodeShell).join('');
  $('#steps').innerHTML = ORDER.map((id, i) => `${i ? '<span class="step-line"></span>' : ''}<span class="step-dot" id="dot-${id}" data-act="focus" data-node="${id}" title="${esc(t('n_' + id))}">${i + 1}</span>`).join('');
  ORDER.forEach(id => renderNode(id, true));
  applyI18n();
  updateChrome();
  for (const id of ORDER) ro.observe($('#node-' + id));
}
function renderNode(id, quiet) {
  const el = $('#body-' + id);
  if (!el) return;
  el.innerHTML = RENDER[id]();
  if (id === 'brief') wireDrop();
  if (!quiet) updateChrome();
}
function updateChrome() {
  const nextId = pendingNext?.id;
  for (const id of ORDER) {
    const st = displayStatus(id), r = readiness(id);
    const node = $('#node-' + id); if (!node) continue;
    node.classList.toggle('is-running', st === 'running');
    node.classList.toggle('is-done', st === 'done' || st === 'skipped');
    node.classList.toggle('is-filled', st === 'filled');
    node.classList.toggle('is-error', st === 'error');
    node.classList.toggle('is-next', id === nextId);
    const pill = $('#pill-' + id); pill.className = 'pill s-' + st; pill.textContent = t('status_' + st);
    const dot = $('#dot-' + id); if (dot) dot.className = 'step-dot s-' + (id === nextId ? 'next' : st);
    const m = $('#model-' + id); if (m) m.textContent = id === 'brief' ? '' : '· ' + headerModel(id);
    const sum = $(`#node-${id} .cfg-sum`); if (sum) sum.textContent = headerModel(id);
    const reason = $('#reason-' + id);
    if (id === 'brief') { reason.textContent = r.ok || REPLAY ? '' : r.reason; reason.className = 'reason' + (r.ok ? '' : ' warn'); continue; }
    const btn = $('#exec-' + id);
    const nodeSt = S[id].status;
    let label = t('execute'), ic = 'play';
    if (st === 'running') { label = t('runningBtn'); ic = 'refresh'; }
    else if (id === 'edit' && !S.edit.enabled) { label = t('skipBtn'); ic = 'arrow'; }
    else if (nodeSt === 'done' || nodeSt === 'skipped') { label = t('rerun'); ic = 'refresh'; }
    else if (nodeSt === 'error') { label = ['video', 'edit', 'assets'].includes(id) ? t('resume') : t('retry'); ic = 'refresh'; }
    btn.innerHTML = `${icon(ic, 14)} ${label}`;
    btn.disabled = !r.ok || autoRunning;
    reason.textContent = st === 'running' || REPLAY ? '' : (r.ok ? '' : r.reason);
    reason.className = 'reason' + (r.ok ? '' : ' warn');
    const cnt = $('#cnt-' + id); if (cnt) cnt.textContent = S.calls[id].length || '';
  }
  const anyRunning = Object.keys(running).length > 0 || autoRunning;
  const auto = $('#btnAuto');
  if (pendingNext) {
    auto.innerHTML = `${icon('next', 14)} ${esc(t('next', { node: t('n_' + pendingNext.id) }))}`;
    auto.disabled = false; auto.classList.add('next');
  } else {
    auto.classList.remove('next');
    auto.innerHTML = autoRunning ? `${icon('refresh', 14)} ${t('autoBusy')}` : `${icon('play', 14)} ${t('autoRun')}`;
    auto.disabled = autoRunning || !!REPLAY || !apiReady() || !briefComplete();
  }
  const stop = $('#btnStop');
  stop.hidden = !anyRunning && !REPLAY;
  stop.innerHTML = REPLAY ? `${icon('x', 13)} ${t('exitReplay')}` : `${icon('stop', 13)} ${t('stop')}`;
  $('#btnReset').disabled = anyRunning || !!REPLAY;
  const rp = $('#btnReplay'); if (rp) rp.disabled = anyRunning || !!REPLAY || (!SERVER.ok && !SHARE);
  const sw = $('#btnSwitch'); if (sw) sw.style.pointerEvents = REPLAY ? 'none' : '';
  $('#apiDot').classList.toggle('ok', apiReady());
  const banner = $('#banner');
  if (SHARE) banner.hidden = true;
  else if (location.protocol === 'file:') { banner.hidden = false; banner.textContent = t('fileBanner'); }
  else if (SERVER.checked && !SERVER.ok) { banner.hidden = false; banner.textContent = t('serverDown'); }
  else banner.hidden = true;
  if (!autoRunning) setRunText();
  requestAnimationFrame(drawWires);
}
function setRunText(activeId) {
  const el = $('#runText');
  if (REPLAY) {
    const sp = { present: t('sp_present'), 1: t('sp_1'), 5: t('sp_5'), 20: t('sp_20') }[REPLAY.speed] || '';
    el.innerHTML = `<span class="rec-dot"></span>${t('replayingNow')} · <b>${esc(REPLAY.title)}</b>${activeId ? ` · ${esc(t('n_' + activeId))}` : ''} · ${esc(sp)}`;
  } else if (autoRunning && activeId) el.innerHTML = `${t('autoRunning')} · <b>${esc(t('n_' + activeId))}</b>`;
  else if (!autoRunning) el.innerHTML = `<span class="mono">${esc(S.runId)}</span>`;
}

/* wires between nodes */
function wireLabel(i) {
  const from = ORDER[i];
  const n = {
    brief: 0, concept: S.assets.items.length, assets: S.assets.items.filter(a => a.status === 'done').length,
    story: S.story.data?.shots?.length || 0,
    video: vMode() === 'single' ? (S.video.take?.status === 'done' ? 1 : 0) : S.video.shots.filter(s => s.status === 'done').length,
    edit: S.video.status === 'done' && ['done', 'skipped'].includes(S.edit.status) ? finalPlan().clips.length : 0,
  }[from];
  return t('w_' + from) + (n ? ` ×${n}` : '');
}
function drawWires() {
  const svg = $('#wires'), labels = $('#labels');
  if (!svg) return;
  let paths = '', lab = '';
  for (let i = 0; i < ORDER.length - 1; i++) {
    const a = $('#node-' + ORDER[i]), b = $('#node-' + ORDER[i + 1]);
    if (!a || !b) continue;
    const x1 = a.offsetLeft + a.offsetWidth, y1 = a.offsetTop + 30, x2 = b.offsetLeft, y2 = b.offsetTop + 30;
    const dx = (x2 - x1) / 2;
    const d = `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
    const on = ['done', 'skipped', 'filled'].includes(displayStatus(ORDER[i]));
    const flow = displayStatus(ORDER[i + 1]) === 'running';
    paths += `<path class="wire ${on ? 'on' : ''}" d="${d}"/><path class="wire-flow ${flow ? 'on' : ''}" d="${d}"/>`;
    lab += `<div class="wire-label ${flow ? 'flow' : on ? 'on' : ''}" style="left:${(x1 + x2) / 2}px;top:${(y1 + y2) / 2 - 22}px">${esc(wireLabel(i))}</div>`;
  }
  svg.innerHTML = paths; labels.innerHTML = lab;
}

/* =====================================================================
   Canvas pan / zoom
   ===================================================================== */
const view = { x: 40, y: 40, k: 1 };
function applyView(animate) {
  const w = $('#world');
  w.classList.toggle('anim', !!animate);
  w.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.k})`;
  const c = $('#canvas');
  c.style.backgroundSize = `${24 * view.k}px ${24 * view.k}px`;
  c.style.backgroundPosition = `${view.x}px ${view.y}px`;
  $('#zVal').textContent = Math.round(view.k * 100) + '%';
}
function zoomAt(px, py, k) {
  k = clamp(k, 0.2, 1.8);
  view.x = px - (px - view.x) * (k / view.k);
  view.y = py - (py - view.y) * (k / view.k);
  view.k = k; applyView(false);
}
function worldBounds() {
  let maxX = 0, maxY = 0;
  for (const id of ORDER) { const n = $('#node-' + id); maxX = Math.max(maxX, n.offsetLeft + n.offsetWidth); maxY = Math.max(maxY, n.offsetTop + n.offsetHeight); }
  return { w: maxX, h: maxY };
}
function fitAll(animate = true) {
  const c = $('#canvas').getBoundingClientRect(), b = worldBounds();
  const k = clamp(Math.min((c.width - 80) / b.w, (c.height - 80) / Math.min(b.h, 1100)), 0.2, 1);
  view.k = k; view.x = (c.width - b.w * k) / 2; view.y = 40;
  applyView(animate);
}
function focusNode(id, animate = true) {
  const n = $('#node-' + id); if (!n) return;
  const c = $('#canvas').getBoundingClientRect();
  const inset = window.FOCUS_INSET_LEFT || 0;   // room kept free on the left (the presentation's caption card)
  const w = c.width - inset;
  const k = clamp(Math.min(1, (c.height - 60) / (n.offsetHeight + 40), (w - 80) / (n.offsetWidth * 2.2)), 0.45, 1);
  view.k = k;
  view.x = inset + w / 2 - (n.offsetLeft + n.offsetWidth / 2) * k;
  view.y = 40 - n.offsetTop * k;   // top-aligned: tall nodes grow downward
  applyView(animate);
}
function setupCanvas() {
  const c = $('#canvas');
  c.addEventListener('wheel', e => {
    const sc = e.target.closest('pre, textarea, .drawer-body');
    if (sc && sc.scrollHeight > sc.clientHeight + 1 && !e.ctrlKey) return;
    e.preventDefault();
    const r = c.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) zoomAt(e.clientX - r.left, e.clientY - r.top, view.k * Math.exp(-e.deltaY * 0.0022));
    else if (e.shiftKey) { view.x -= e.deltaY; applyView(false); }
    else { view.x -= e.deltaX; view.y -= e.deltaY; applyView(false); }
  }, { passive: false });
  let drag = null;
  c.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.button !== 1) return;
    if (e.target.closest('.node') && e.button === 0) return;
    drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    c.classList.add('panning'); c.setPointerCapture(e.pointerId);
  });
  c.addEventListener('pointermove', e => { if (!drag) return; view.x = drag.vx + e.clientX - drag.x; view.y = drag.vy + e.clientY - drag.y; applyView(false); });
  const end = () => { drag = null; c.classList.remove('panning'); };
  c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
}

/* =====================================================================
   Events
   ===================================================================== */
let briefSyncT = null;
function setupEvents() {
  const world = $('#world');
  world.addEventListener('input', e => {
    const el = e.target, bind = el.dataset.bind;
    if (!bind || REPLAY || el.value === '__custom__') return;
    let v = el.type === 'checkbox' ? el.checked : el.value;
    if (el.dataset.type === 'num') v = Number(v);
    setPath(S, bind, v);
    const show = $(`[data-show="${bind}"]`); if (show) show.textContent = Number(v).toFixed(1);
    save();
    if (bind.startsWith('brief.') || bind.startsWith('edit.') || el.tagName === 'SELECT') updateChrome();
    // keep the next node's "inputs" preview in sync with what is being typed
    if (bind.startsWith('brief.')) { clearTimeout(briefSyncT); briefSyncT = setTimeout(() => { if (!isRunning('concept')) renderNode('concept'); }, 300); }
  });
  world.addEventListener('change', e => {
    const el = e.target;
    if (REPLAY) return;
    if (el.tagName === 'SELECT' && el.value === '__custom__') {
      const id = (prompt(t('customPrompt')) || '').trim();
      if (id) {
        const kind = el.dataset.kind, list = customModels(kind);
        if (!list.includes(id)) { list.push(id); lsSet('wc-custom-' + kind, JSON.stringify(list)); }
        setPath(S, el.dataset.bind, id); save();
      }
    }
    if (el.tagName === 'SELECT') normalizeConfig();
    const r = el.dataset.refresh;
    if (r) r.split(',').forEach(id => renderNode(id));
    updateChrome();
  });
  world.addEventListener('toggle', e => {
    const k = e.target.dataset?.key; if (!k) return;
    if (e.target.open) uiOpen.add(k); else uiOpen.delete(k);
    lsSet('wc-open', JSON.stringify([...uiOpen]));
  }, true);
  document.addEventListener('click', e => {
    const a = e.target.closest('[data-act]');
    if (a) {
      const act = a.dataset.act, id = a.dataset.node, i = Number(a.dataset.i);
      switch (act) {
        case 'exec': execSafe(id); break;
        case 'log': openDrawer(id); break;
        case 'focus': focusNode(id, true); break;
        case 'pick-photo': $('#photoInput').click(); break;
        case 'rm-photo': S.brief.images.splice(i, 1); save(); renderNode('brief'); renderNode('concept'); break;
        case 'zoom': lightbox(`<img src="${esc(S.brief.images[Number(a.dataset.src)].dataUrl)}" alt="">`); break;
        case 'zoom-url': lightbox(`<img src="${esc(a.dataset.src)}" alt="">`); break;
        case 'regen': execSafe('assets', { only: i }); break;
        case 'retry-shot': execSafe('video', { only: i }); break;
        case 'retry-take': execSafe('video', { only: 0 }); break;
        case 'retry-edit': execSafe('edit', { only: i }); break;
        case 'copy': navigator.clipboard?.writeText(a.dataset.text).then(() => { a.textContent = t('copied'); }); break;
      }
      return;
    }
    const rec = e.target.closest('.rec[data-run]');
    if (rec) startReplay(rec.dataset.run);
  });
  $('#photoInput').addEventListener('change', e => { addPhotos([...e.target.files]); e.target.value = ''; });

  $('#drawerClose').innerHTML = icon('x');
  $('#drawerClose').onclick = () => { $('#drawer').hidden = true; drawerNode = null; };
  $('#lightbox').addEventListener('click', e => { if (e.target.id === 'lightbox') { e.currentTarget.hidden = true; e.currentTarget.innerHTML = ''; } });

  $('#btnSettings').onclick = openSettings;
  $('#modalClose').innerHTML = icon('x');
  $('#modalClose').onclick = closeSettings; $('#cfgCancel').onclick = closeSettings;
  $('#cfgSave').onclick = () => applyPreset($('#cfgPreset').value);
  $('#cfgTest').onclick = async () => {
    const out = $('#testRes');
    out.textContent = t('testing'); out.className = 'test-res';
    try {
      await checkServer(); updateChrome(); fillCredNote();
      const r = await fetch('/canvas/proxy' + EP.models);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw apiError(r.status, d);
      out.textContent = t('connOk', { n: d.data?.length ?? 0 }); out.className = 'test-res ok';
    } catch (e) { out.textContent = t('connFail', { e: e.message }); out.className = 'test-res bad'; }
  };

  $('#btnAuto').onclick = () => { if (pendingNext) advance(); else autoRun(); };
  $('#btnStop').onclick = () => { if (REPLAY) exitReplay(); else stopAll(); };
  $('#btnReset').onclick = () => {
    if (!confirm(t('resetConfirm'))) return;
    S = freshState(S); save(); buildAll(); fitAll(true);
  };
  $('#btnLang').onclick = () => { LANG = LANG === 'en' ? 'vi' : 'en'; lsSet('wc-lang', LANG); buildAll(); setRunText(); };
  if (PRESENTER) {
    $('#btnStep').onclick = () => { stepMode = !stepMode; lsSet('wc-step', stepMode ? '1' : '0'); applyI18n(); };
    $('#btnReplay').onclick = openReplayPicker;
    $('#replayClose').innerHTML = icon('x');
    $('#replayClose').onclick = () => { $('#replayModal').hidden = true; };
  }
  $('#zIn').innerHTML = icon('plus'); $('#zOut').innerHTML = icon('minus');
  $('#zIn').onclick = () => { const r = $('#canvas').getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, view.k * 1.2); };
  $('#zOut').onclick = () => { const r = $('#canvas').getBoundingClientRect(); zoomAt(r.width / 2, r.height / 2, view.k / 1.2); };
  $('#zFit').onclick = () => fitAll(true);
  $('#zFollow').onclick = () => { followOn = !followOn; lsSet('wc-follow', followOn ? '1' : '0'); applyI18n(); };
  document.addEventListener('keydown', e => {
    if (window.DECK_ON) return;   // the presentation (deck.js) owns the keyboard while it runs
    if (e.key === 'Escape') { closeSettings(); $('#replayModal').hidden = true; $('#lightbox').hidden = true; $('#lightbox').innerHTML = ''; return; }
    // presenter shortcuts (ignored while typing): next step, 1-7 jump to a node, F fits everything
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, textarea, select, [contenteditable]') || !$('#modal').hidden || !$('#replayModal').hidden) return;
    if (pendingNext && [' ', 'ArrowRight', 'PageDown', 'Enter'].includes(e.key)) { e.preventDefault(); advance(); return; }
    if (/^[1-7]$/.test(e.key)) focusNode(ORDER[Number(e.key) - 1], true);
    else if (e.key === 'f' || e.key === 'F') fitAll(true);
  });
}

function wireDrop() {
  const d = $('#drop'); if (!d || REPLAY) return;
  d.addEventListener('dragover', e => { e.preventDefault(); d.classList.add('over'); });
  d.addEventListener('dragleave', () => d.classList.remove('over'));
  d.addEventListener('drop', e => { e.preventDefault(); d.classList.remove('over'); addPhotos([...e.dataTransfer.files].filter(f => f.type.startsWith('image/'))); });
}
// photos are shrunk in the browser so requests stay small
async function addPhotos(files) {
  const room = 3 - S.brief.images.length;
  if (files.length > room) toast(t('tooMany'), 'bad');
  for (const f of files.slice(0, Math.max(0, room))) {
    try { S.brief.images.push({ name: f.name, dataUrl: await shrink(f, 1280) }); } catch {}
  }
  save(); renderNode('brief'); renderNode('concept');
}
function shrink(file, max) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
      const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height); ctx.drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url); res(cv.toDataURL('image/jpeg', 0.9));
    };
    img.onerror = rej; img.src = url;
  });
}

/* drawer (API log) */
let drawerNode = null;
function openDrawer(id) { drawerNode = id; $('#drawer').hidden = false; renderDrawer(); }
function refreshLog(node) {
  const cnt = $('#cnt-' + node); if (cnt) cnt.textContent = S.calls[node].length || '';
  if (drawerNode === node && !$('#drawer').hidden) { clearTimeout(refreshLog.t); refreshLog.t = setTimeout(renderDrawer, 150); }
}
function renderDrawer() {
  const id = drawerNode; if (!id) return;
  $('#drawerTitle').innerHTML = `${icon('code')} ${esc(t('apiLog'))} · ${esc(t('n_' + id))}`;
  const calls = S.calls[id] || [];
  const body = $('#drawerBody');
  const openIds = new Set($$('details.call[open]', body).map(d => d.dataset.id));
  const host = validHost(CFG.host) ? new URL(CFG.host).host : '';
  body.innerHTML = calls.length ? calls.map((c, idx) => {
    const stCls = c.status == null ? 'pend' : (c.status >= 200 && c.status < 300 ? 'ok' : 'bad');
    const open = openIds.size ? openIds.has(c.id) : idx === 0;
    return `<details class="call" data-id="${esc(c.id)}" ${open ? 'open' : ''}>
      <summary><span class="m ${esc(c.method)}">${esc(c.method)}</span><span class="p" title="${esc(host + c.path)}">${esc(c.path)}</span><span class="st ${stCls}">${esc(c.status ?? '…')}</span><span class="ms">${c.ms != null ? (c.ms / 1000).toFixed(1) + 's' : ''}</span></summary>
      <div class="lab">${esc(c.label)}${c.polls ? ' · ' + t('polls', { n: c.polls }) : ''} · ${new Date(c.at).toLocaleTimeString()}${c.path.startsWith('/local') ? '' : ' · ' + esc(host)}</div>
      <div class="call-body">${c.req ? `<div class="lbl">${t('request')}</div><pre>${hlJSON(c.req)}</pre>` : ''}<div class="lbl">${t('response')}</div><pre>${c.res ? hlJSON(c.res) : '…'}</pre></div>
    </details>`;
  }).join('') : `<div class="note">${t('noCalls')}</div>`;
}

function lightbox(html) { const lb = $('#lightbox'); lb.innerHTML = html; lb.hidden = false; }

/* settings modal */
function fillCredNote() {
  const host = validHost(CFG.host) ? new URL(CFG.host).host : CFG.host;
  $('#credNote').innerHTML = SERVER.creds
    ? `${icon('target', 12)} ${esc(t('credsOk', { host }))}`
    : `${esc(t('credsMissing'))} <a href="/">${esc(t('openStudio'))}</a>`;
}
function openSettings() {
  fillCredNote();
  $('#cfgPreset').innerHTML = PRESETS.map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
  $('#cfgPreset').disabled = $('#cfgSave').disabled = !PRESETS.length || !!REPLAY || autoRunning;
  $('#testRes').textContent = ''; $('#testRes').className = 'test-res';
  $('#modal').hidden = false; setTimeout(() => $('#cfgPreset').focus(), 50);
}
function closeSettings() { $('#modal').hidden = true; }
// reset to a recorded run's brief, models and step settings; keeps the uploaded product photos
function applyPreset(id) {
  const pr = PRESETS.find(x => x.id === id);
  if (!pr || REPLAY || autoRunning) return;
  if (S.concept.startedAt && !confirm(t('resetConfirm'))) return;
  const images = S.brief.images || [];
  S = freshState({ ...pr.settings, brief: { ...pr.settings.brief, images } });
  if (pr.lang === 'en' || pr.lang === 'vi') { LANG = pr.lang; lsSet('wc-lang', LANG); }
  save(); closeSettings(); buildAll(); fitAll(true); setRunText();
  toast(t('presetApplied'), 'ok');
}

function applyI18n() {
  document.documentElement.lang = LANG;
  $$('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
  $$('[data-i18n-ph]').forEach(el => { el.placeholder = t(el.dataset.i18nPh); });
  $('#btnReset').innerHTML = `${icon('trash', 14)} <span class="lbl-hide">${t('reset')}</span>`;
  $('#btnLang').innerHTML = `${icon('globe', 14)} ${t('langBtn')}`;
  $('#btnSwitch').innerHTML = `${icon(PRESENTER ? 'board' : 'present', 14)} <span class="lbl-hide">${t(PRESENTER ? 'toLive' : 'toPresenter')}</span>`;
  $('#zFit').innerHTML = `${icon('fit', 13)} ${t('fit')}`;
  $('#zFollow').innerHTML = `${icon('target', 13)} ${t('follow')}`;
  $('#zFollow').classList.toggle('on', followOn);
  $('#zIn').title = t('zoomIn'); $('#zOut').title = t('zoomOut');
  if (PRESENTER) {
    $('#btnStep').innerHTML = `${icon('steps', 14)} <span class="lbl-hide">${t('stepMode')}</span>`;
    $('#btnStep').title = t('stepTip');
    $('#btnStep').classList.toggle('on', stepMode);
    $('#btnReplay').innerHTML = `${icon('replay', 14)} <span class="lbl-hide">${t('replay')}</span>`;
  }
  if (drawerNode) renderDrawer();
  updateChrome();
  emit('wc:i18n');
}

/* =====================================================================
   Shareable demo: a welcome card instead of API settings, three ways to see the recording
   ===================================================================== */
async function shareInit() {
  // the navbar demo picker persists its choice; shareInit only runs on the presentation page,
  // and deck.js may not be evaluated yet this early, so do not gate on dkStart here
  if (SHARE.runs.length > 1) {
    const saved = lsGet('wc-deck-run');
    if (saved && SHARE.runs.some(r => r.runId === saved)) SHARE.run = saved;
  }
  try {
    const r = await fetch(`/canvas/output/${encodeURIComponent(SHARE.run)}/run.json`, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    SHARE.rec = wcSanitizeRecording(await r.json());
    if (!SHARE.rec) throw new Error('invalid recording');
    S = freshState(SHARE.rec); S.runId = SHARE.rec.runId;   // the brief as it was, every step still to come
    buildAll(); fitAll(true);
  } catch (e) { toast(`${t('loadFail')}: ${e.message}`, 'bad'); }
  shareNav();
  // open straight into the presentation; the welcome card is only the load-failure fallback
  if (SHARE.rec && typeof dkStart === 'function') { SHARE.view = 'deck'; DK.pick = SHARE.run; dkStart(); }
  else if (SHARE.rec && SHARE.view === 'replay') startReplay(SHARE.run, { rec: SHARE.rec, speed: 'present', step: false });
  else if (SHARE.rec && SHARE.view === 'result') showFinished(SHARE.rec);
  else shareWelcome();
}
// the finished canvas straight away: the recording is the state the run ended in
function showFinished(rec) {
  rec = wcSanitizeRecording(rec);
  if (!rec) { toast(t('loadFail'), 'bad'); return; }
  if (REPLAY) exitReplay();
  REPLAY = { rec, speed: '', live: S, title: rec.concept?.data?.title || rec.brief?.product || rec.runId };
  S = JSON.parse(JSON.stringify(rec)); delete S.prices;
  $('#drawer').hidden = true; drawerNode = null;
  buildAll(); fitAll(true); setRunText();
}
// one dispatcher for the welcome card and the top-right menu: lang toggles in place,
// the three views leave the deck first so they always start from a clean canvas
function shareAct(act) {
  if (!SHARE.rec) return;
  if (act === 'lang') { LANG = LANG === 'en' ? 'vi' : 'en'; lsSet('wc-lang', LANG); buildAll(); setRunText(); return; }
  if (typeof DK !== 'undefined' && DK.on) dkExit();
  SHARE.view = act;
  if (act === 'deck' && typeof dkStart === 'function') { DK.pick = SHARE.run; dkStart(); }
  else if (act === 'replay') startReplay(SHARE.run, { rec: SHARE.rec, speed: 'present', step: false });
  else if (act === 'result') showFinished(SHARE.rec);
}
// navbar demo picker: swap the recording behind every view, keeping the current slide position
async function shareSwitchRun(runId) {
  if (!SHARE || runId === SHARE.run) return;
  let rec;
  try {
    const r = await fetch(`/canvas/output/${encodeURIComponent(runId)}/run.json`, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    rec = wcSanitizeRecording(await r.json());
    if (!rec) throw new Error('invalid recording');
  } catch (e) { toast(`${t('loadFail')}: ${e.message}`, 'bad'); return; }
  const beat = DK.on ? DK.i : 0;
  const view = SHARE.view || 'deck';
  if (DK.on) dkExit();
  if (REPLAY) exitReplay();
  SHARE.run = runId; SHARE.rec = rec;
  lsSet('wc-deck-run', runId);
  S = freshState(rec); S.runId = rec.runId;
  Object.assign(DK, { pick: runId, runId, rec, source: 'rec' });
  buildAll(); fitAll(true); setRunText(); fillShareNav();
  if (view === 'deck') { await dkStart(); if (beat > 0) dkGo(Math.min(beat, DK.beats.length - 1), 1); }
  else if (view === 'replay') startReplay(runId, { rec, speed: 'present', step: false });
  else if (view === 'result') showFinished(rec);
}
// fixed top-right cluster, above the deck: a views menu plus a language toggle that works at any beat
function shareNav() {
  if ($('#shareNav')) return;
  const demoPick = typeof dkStart === 'function' && SHARE.runs.length > 1;
  document.body.insertAdjacentHTML('beforeend', `
<div id="shareNav">
  ${demoPick ? '<button class="btn ghost sm" id="snDemo" aria-haspopup="true"></button>' : ''}
  <button class="btn ghost sm" id="snMenu" aria-haspopup="true"></button>
  <button class="btn ghost sm" id="snLang"></button>
  <div class="sn-menu" id="snMenuList" hidden></div>
  ${demoPick ? '<div class="sn-menu" id="snDemoList" hidden></div>' : ''}
</div>`);
  const list = $('#snMenuList');
  const demoList = $('#snDemoList');
  $('#snMenu').onclick = e => { e.stopPropagation(); if (demoList) demoList.hidden = true; list.hidden = !list.hidden; };
  if (demoList) {
    $('#snDemo').onclick = e => { e.stopPropagation(); list.hidden = true; demoList.hidden = !demoList.hidden; };
    demoList.addEventListener('click', e => {
      const b = e.target.closest('[data-run]'); if (!b) return;
      demoList.hidden = true; shareSwitchRun(b.dataset.run);
    });
  }
  $('#snLang').onclick = () => shareAct('lang');
  list.addEventListener('click', e => {
    const b = e.target.closest('[data-share]'); if (!b) return;
    list.hidden = true; shareAct(b.dataset.share);
  });
  document.addEventListener('click', e => { if (!e.target.closest('#shareNav')) { list.hidden = true; if (demoList) demoList.hidden = true; } });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!list.hidden) { list.hidden = true; e.stopPropagation(); }
    if (demoList && !demoList.hidden) { demoList.hidden = true; e.stopPropagation(); }
  }, true);
  document.addEventListener('wc:i18n', fillShareNav);
  fillShareNav();
}
function fillShareNav() {
  if (!$('#shareNav')) return;
  $('#snMenu').innerHTML = icon('board', 14);
  $('#snMenu').title = t('shareKicker');
  $('#snLang').innerHTML = `${icon('globe', 13)} <span class="lbl-hide">${esc(t('shareLang'))}</span>`;
  const opt = (act, ic, title, sub) => `<button class="rec" data-share="${act}"><span class="ph0">${icon(ic, 18)}</span><span class="meta"><b>${esc(title)}</b><span>${esc(sub)}</span></span></button>`;
  // the presentation option only exists when deck.js is loaded (demos.html plays recordings without it)
  $('#snMenuList').innerHTML = (typeof dkStart === 'function' ? opt('deck', 'present', t('shareDeck'), t('shareDeckSub')) : '') + opt('replay', 'replay', t('shareReplay'), t('shareReplaySub')) + opt('result', 'board', t('shareResult'), t('shareResultSub'));
  const dl = $('#snDemoList');
  if (dl) {
    $('#snDemo').innerHTML = `${icon('film', 14)} <span class="lbl-hide">${esc(t('shareDemo'))}</span>`;
    $('#snDemo').title = t('shareDemoSub');
    dl.innerHTML = SHARE.runs.map(r => `
      <button class="rec${r.runId === SHARE.run ? ' sel' : ''}" data-run="${esc(r.runId)}">
        ${r.thumb ? `<img src="${esc(r.thumb)}" alt="">` : `<span class="ph0">${icon('film', 18)}</span>`}
        <span class="meta"><b>${esc(r.title)}</b><span>${esc(r.video || '')}${r.totalMs ? ' · ' + fmtDur(r.totalMs) : ''}${r.cost != null ? ' · ' + fmtMoney(r.cost) : ''}</span></span>
      </button>`).join('');
  }
}
function shareWelcome() {
  let m = $('#shareModal');
  if (!m) {
    document.body.insertAdjacentHTML('beforeend', '<div class="modal share-modal" id="shareModal" hidden><div class="modal-card wide" id="shareCard"></div></div>');
    m = $('#shareModal');
    m.addEventListener('click', e => {
      const b = e.target.closest('[data-share]'); if (!b) return;
      if (b.dataset.share !== 'lang') m.hidden = true;
      shareAct(b.dataset.share);
    });
    document.addEventListener('wc:i18n', () => { if (!m.hidden) fillShare(); });
  }
  fillShare();
  m.hidden = false;
}
function fillShare() {
  const meta = SHARE.runs.find(r => r.runId === SHARE.run) || {};
  const opt = (act, ic, title, sub, primary) => `<button class="rec${primary ? ' sel' : ''}" data-share="${act}"><span class="ph0">${icon(ic, 20)}</span><span class="meta"><b>${esc(title)}</b><span>${esc(sub)}</span></span></button>`;
  $('#shareCard').innerHTML = `
    <div class="modal-head"><h3>${esc(t('shareKicker'))}</h3><button class="btn ghost sm" data-share="lang">${icon('globe', 13)} ${esc(t('shareLang'))}</button></div>
    <div class="modal-body">
      <div class="share-hero">${meta.thumb ? `<img src="${esc(meta.thumb)}" alt="">` : ''}<div><h2>${esc(t('shareTitle'))}</h2>
        <p class="note">${esc(meta.title || '')}${meta.video ? ' · ' + esc(meta.video) : ''}${meta.totalMs ? ' · ' + fmtDur(meta.totalMs) : ''}</p></div></div>
      <p class="share-lead">${esc(t('shareLead'))}</p>
      <div class="rec-list">${opt('deck', 'present', t('shareDeck'), t('shareDeckSub'), true)}${opt('replay', 'replay', t('shareReplay'), t('shareReplaySub'))}${opt('result', 'board', t('shareResult'), t('shareResultSub'))}</div>
      <div class="note">${esc(t('shareKeys'))}</div>
    </div>`;
}

/* =====================================================================
   Init
   ===================================================================== */
// running timers; during replay they tick at the recorded speed
setInterval(() => { const now = Date.now(); $$('[data-since]').forEach(el => { el.textContent = fmtDur((now - Number(el.dataset.since)) * Number(el.dataset.scale || 1)); }); }, 1000);
// re-check the server / ffmpeg until both are there
setInterval(async () => {
  if (SERVER.ok && SERVER.ffmpeg) return;
  const before = JSON.stringify(SERVER); await checkServer();
  if (JSON.stringify(SERVER) !== before) { renderNode('final'); updateChrome(); }
}, 8000);

(async function init() {
  document.title = SHARE ? 'WonderClip Ad Studio · Demo' : PRESENTER ? 'WonderClip Ad Studio · Presenter' : 'WonderClip Ad Studio';
  buildShell();
  setupCanvas();
  setupEvents();
  normalizeConfig();
  buildAll();
  requestAnimationFrame(() => fitAll(false));
  await checkServer();
  ORDER.forEach(id => renderNode(id, true));
  updateChrome();
  if (SERVER.ok && !apiReady() && !PRESENTER) openSettings();
  loadCatalog();
  if (SHARE) shareInit();
})();
