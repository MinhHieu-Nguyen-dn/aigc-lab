'use strict';
/* Presentation for /canvas/presenter: one flow for the talk.
   Slides about WonderClip and Model Studio → the canvas demo (a recorded run replayed step by step,
   or a live run) with a caption card per step → result slides built from that run's own data.
   Same controls throughout: → / Space / PageDown / Enter = next, ← / PageUp = back, Esc = leave. */

const DK = { on: false, i: 0, beats: [], rec: null, runId: null, source: 'rec', speed: 'present', demo: 'idle', demoNode: null, notes: null, startedAt: 0, pick: null, prevFollow: null, barT: null, demoGen: 0, demoRun: null, ucGroup: 'A' };
window.DECK_ON = false;
const DECK_ORDER = ['title', 'challenge', 'wonderclip', 'modes', 'modelstudio', 'models', 'spotlight', 'pipeline', 'demo', 'result', 'summary', 'advantages', 'usecases', 'aidge', 'vision', 'closing'];
const L = (en, vi) => (LANG === 'vi' ? vi : en);

Object.assign(ICONS, {
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  coins: '<ellipse cx="9" cy="7" rx="6" ry="3"/><path d="M3 7v4c0 1.7 2.7 3 6 3s6-1.3 6-3V7"/><path d="M9 14v3c0 1.7 2.7 3 6 3s6-1.3 6-3v-4c0-1.6-2.4-2.9-5.5-3"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  shield: '<path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  zap: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  msg: '<path d="M4 5h16v11H8l-4 4z"/><path d="M8 9.5h8M8 12.5h5"/>',
  sliders: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  cpu: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  star: '<path d="m12 3 2.7 5.8 6.3.8-4.6 4.3 1.2 6.1L12 17l-5.6 3 1.2-6.1L3 9.6l6.3-.8z"/>',
});

/* ---------------------------------------------------------------------
   Data: slides use the chosen recording (or the live workspace)
   --------------------------------------------------------------------- */
const dkRun = () => (REPLAY || DK.source === 'live') ? S : (DK.rec || S);
const dkDate = () => new Date().toLocaleDateString(LANG === 'vi' ? 'vi-VN' : 'en-US', { year: 'numeric', month: 'long' });
function dkModels(st) {
  const items = st.assets?.items || [];
  const img = [...new Set(items.filter(i => i.status === 'done' && i.model).map(i => i.model))];
  return {
    concept: st.concept?.model || '',
    assets: img.length ? img : [st.assets?.editModel, st.assets?.genModel].filter(Boolean),
    story: st.story?.model || '',
    video: st.video?.ran?.model || st.video?.model || '',
    mode: st.video?.ran?.mode || st.video?.mode || 'single',
    res: st.video?.ran?.res || st.video?.resolution || '720P',
    edit: st.edit?.status === 'skipped' || st.edit?.enabled === false ? '' : (st.edit?.model || ''),
    editRes: st.edit?.resolution || '720P',
  };
}
function dkPrice(m, kind, st, res) {
  const p = price(m, st);
  if (!p) return t('na');
  if (kind === 'llm') return p.in != null ? `$${p.in} / $${p.out ?? '?'} · 1M tok` : t('na');
  if (kind === 'img') return p.img != null ? `$${p.img} / img` : t('na');
  const v = vprice(m, res, st);
  return v != null ? `$${v} / s · ${res}` : t('na');
}
function dkTotals(st) {
  try { const rows = summaryRows(st); return { rows, ...summaryTotals(rows) }; }
  catch { return { rows: [], ms: 0, cost: null, known: false }; }
}
function dkRegion() {
  const m = /\.([a-z]{2}-[a-z]+-\d)\.maas\./.exec(CFG.host || '');
  const names = { 'ap-southeast-1': L('Singapore', 'Singapore'), 'cn-beijing': L('Beijing', 'Bắc Kinh'), 'us-east-1': L('Virginia', 'Virginia'), 'ap-northeast-1': L('Tokyo', 'Tokyo'), 'eu-central-1': L('Frankfurt', 'Frankfurt'), 'cn-hongkong': L('Hong Kong', 'Hồng Kông') };
  return m ? (names[m[1]] || m[1]) : L('Singapore', 'Singapore');
}
const dkCard = (ic, title, body, extra = '', badge = '', list = null) => `<div class="dcard bd ${extra}">${badge ? `<span class="badge">${badge}</span>` : ''}<div class="dic">${icon(ic, 28)}</div><h3>${title}</h3><p>${body}</p>${list ? `<ul>${list.map(x => `<li>${x}</li>`).join('')}</ul>` : ''}</div>`;
const dkEmpty = msg => `<div class="dempty bd">${icon('film', 40)}<span>${msg}</span></div>`;

/* ---------------------------------------------------------------------
   Slides (Korean / English)
   --------------------------------------------------------------------- */
function ucGroups() {
  return {
    A: { label: L('Business · E-commerce', 'Kinh doanh · Sàn TMĐT'), items: [
      { t: L('Flash-sale bundle video', 'Video flash sale gom món'), d: L('Bundle 2–4 discounted items into one short spot.', 'Gom 2–4 món giảm giá vào một video ngắn.') },
      { t: L('Countdown video', 'Video đếm ngược'), d: L('Grand opening, launch or livestream hour.', 'Khai trương, mở bán hoặc giờ livestream.') },
      { t: L('Product photo cut-out', 'Tách nền ảnh sản phẩm thật'), d: L('Clean background from real product photos.', 'Tách nền sạch từ ảnh sản phẩm thật.') },
      { t: L('Livestream into selling videos', 'Livestream thành video bán hàng'), d: L("Drop the day's prices and deals, cut per product, approve 3 samples before the whole batch.", 'Bỏ giá và deal trong ngày, cắt theo từng sản phẩm, duyệt 3 video mẫu rồi mới làm cả lô.') },
    ] },
    B: { label: L('Marketing · Content', 'Marketing · Nội dung'), items: [
      { t: L('One document, many shorts', 'Một tài liệu, nhiều video ngắn'), d: L('Turn a single document into a series of short videos.', 'Biến một tài liệu thành nhiều video ngắn.') },
      { t: L('Sales script + 3 hooks', 'Kịch bản bán hàng + 3 câu mở đầu'), d: L('A sales script with three opening lines to test.', 'Kịch bản bán hàng kèm ba câu mở đầu để thử.') },
      { t: L('Professional product intro', 'Video giới thiệu sản phẩm chuyên nghiệp'), d: L('The polished product video shown in this demo.', 'Video giới thiệu sản phẩm chỉn chu, chính là video đã demo trong bài này.'), demo: true },
      { t: L('Post package + copy review', 'Gói đăng bài + soát lời quảng cáo'), d: L('Cover, title, description, hashtags. The machine never auto-posts.', 'Ảnh bìa, tiêu đề, mô tả, hashtag. Máy không tự đăng.') },
      { t: L('Optimize a running ad', 'Tối ưu video quảng cáo đang chạy'), d: L('Feed the video with spend, messages and orders; fix the weak spot or clone the winner.', 'Đưa video kèm số chi tiêu, tin nhắn, đơn; máy sửa đúng chỗ yếu hoặc nhân bản bản thắng.') },
      { t: L('Learn from winning competitors', 'Học video đang thắng của đối thủ'), d: L('See how to shoot the product, from winning videos and real customer words.', 'Biết sản phẩm nên quay kiểu nào, từ video đã thắng và lời khách thật.') },
      { t: L('Storytelling sales video', 'Video kể chuyện bán hàng'), d: L('A character meets a problem, a turning point, the product is the answer.', 'Nhân vật gặp vấn đề, bước ngoặt, sản phẩm là lời giải.') },
    ] },
    C: { label: L('Media · Shoot & edit', 'Media · Quay dựng'), items: [
      { t: L('Edit staff phone clips', 'Dựng clip nhân viên quay bằng điện thoại'), d: L('Pick moments, big text, subtitles, music while keeping the real voice.', 'Chọn khoảnh khắc, chữ lớn, phụ đề, nhạc, vẫn giữ giọng thật.') },
      { t: L('Horizontal to vertical', 'Đổi video ngang thành dọc'), d: L('Reframe horizontal video for TikTok / Reels.', 'Đổi khung video ngang cho TikTok / Reels.') },
      { t: L('Animated captions', 'Chữ hiệu ứng cho video nói'), d: L('Effect text for talking-head and webinar videos.', 'Chữ hiệu ứng cho video nói chuyện / webinar.') },
      { t: L('Cut old video into a shot library', 'Cắt video cũ thành kho cảnh'), d: L('2–5s shots inserted at the right spoken line, so the video is less monotone talking-head.', 'Cảnh 2–5 giây chèn đúng câu đang nói, bớt cảnh người đứng nói một màu.') },
      { t: L('Vietnamese dubbing', 'Lồng tiếng Việt video nước ngoài'), d: L('Multiple roles, keep the music, Vietnamese subtitles.', 'Nhiều vai, giữ nhạc, thay sub Việt.') },
    ] },
  };
}
/* Aidge packaged services: prepaid packs (1-year validity) from the Aidge price list. */
function aidgeServices() {
  return [
    { ic: 'image', name: L('Image Translation (Pro)', 'Dịch ảnh (Pro)'), pack: L('100,000 images', '100.000 ảnh'), usd: 1200, list: 1250, off: '−4%', per: '$0.012', perVnd: 0.012, unit: L('image', 'ảnh') },
    { ic: 'film', name: L('Video Translation', 'Dịch video'), pack: L('100,000 seconds', '100.000 giây'), usd: 2160, list: 2400, off: '−10%', per: '$0.0216', perVnd: 0.0216, unit: L('second', 'giây') },
    { ic: 'wand', name: L('Object Removal', 'Xóa vật thể'), pack: L('100,000 images', '100.000 ảnh'), usd: 729, list: 1210, off: '−40%', per: '$0.00729', perVnd: 0.00729, unit: L('image', 'ảnh') },
    { ic: 'focus', name: L('Smart Cutout', 'Tách nền thông minh'), pack: L('100,000 images', '100.000 ảnh'), usd: 45, list: 50, off: '−10%', per: '$0.00045', perVnd: 0.00045, unit: L('image', 'ảnh') },
  ];
}
/* Vision: one 30-variant batch under three operating models, Vietnam market rates (VND source, USD reference). */
function visionStages() {
  return [
    { tag: L('Mid-2025 · Manual', 'Giữa 2025 · Thủ công'), badge: L('Baseline 100%', 'Cơ sở 100%'), cls: 'base',
      people: L('6 people', '6 người'), days: L('12–14 days', '12–14 ngày'), vnd: 45000000, pN: 6, dN: 14, cPct: 100,
      roles: L('1 writer (30 scripts) · 1 designer (cut-outs, backgrounds, 30 thumbnails) · 3 video editors · 1 team lead.', '1 người viết kịch bản (30 kịch bản) · 1 designer (tách nền, ghép nền, 30 thumbnail) · 3 dựng phim · 1 trưởng nhóm.'),
      note: L('Bottleneck: editors repeat the same operations across 30 timelines.', 'Nút thắt: dựng phim lặp lại cùng thao tác trên 30 timeline.') },
    { tag: L('Oct 2026 · Agentic AI', '10/2026 · Agentic AI'), badge: L('−65.5%', '−65,5%'), cls: 'save',
      people: L('2 people', '2 người'), days: L('3–4 days', '3–4 ngày'), vnd: 15500000, pN: 2, dN: 4, cPct: 34,
      roles: L('1 senior AI editor (text-based editing, code-generated batches) · 1 creative lead (idea, hook, final approval).', '1 AI editor senior (dựng bằng văn bản, sinh lô bằng code) · 1 creative lead (ý tưởng, hook, duyệt cuối).'),
      note: L('Bottleneck: a human still tunes the first-3-second hook.', 'Nút thắt: con người vẫn tinh chỉnh hook 3 giây đầu.') },
    { tag: L('Oct 2027 · End-to-end (forecast)', '10/2027 · Đầu-cuối (dự phóng)'), badge: L('−85.5%', '−85,5%'), cls: 'save', forecast: true,
      people: L('1 AI Creative Director', '1 AI Creative Director'), days: L('1 day', '1 ngày'), vnd: 6500000, pN: 1, dN: 1, cPct: 14,
      roles: L('The director orchestrates agents generating A/B variants with image, voice and subtitles in sync. No junior editors.', 'Director điều phối các agent sinh biến thể A/B với ảnh, giọng đọc, phụ đề đồng bộ. Không còn editor junior.'),
      note: L('The challenge shifts to script ideas and distribution strategy.', 'Thách thức chuyển sang ý tưởng kịch bản và chiến lược phân phối.') },
  ];
}
const SLIDES = {
  title: {
    name: () => L('Opening', 'Mở đầu'),
    html: () => `
      <div class="kicker">Alibaba Cloud WonderClip × Model Studio</div>
      <h1>${L('From one product photo<br>to a <em>30-second ad</em>', 'Từ một ảnh sản phẩm<br>đến <em>quảng cáo 30 giây</em>')}</h1>
      <p class="lead">${L('One AI workflow from concept to product photo, storyboard, video and editing, shown as a live demo', 'Một quy trình AI từ ý tưởng đến ảnh sản phẩm, storyboard, video và chỉnh sửa, demo trực tiếp')}</p>
      <div class="title-brand bd"><img class="logo-xl" src="assets/wonderclip-mark.svg" alt="WonderClip"><div><b>WonderClip Ads</b><span>${esc(dkDate())}</span></div></div>`,
    notes: () => L('I will walk through making a 30-second ad from one product photo and a one-line direction. The screen that actually made the ad is the presentation.', 'Tôi sẽ trình bày cách làm một quảng cáo 30 giây từ một ảnh sản phẩm và một dòng định hướng. Chính màn hình đã tạo ra quảng cáo này là bài thuyết trình.'),
  },
  challenge: {
    name: () => L('The challenge', 'Thách thức'),
    html: () => `
      <div class="kicker">${L('The challenge', 'Thách thức')}</div>
      <h2>${L('Short-form ads must be <em>more, faster, more consistent</em>', 'Quảng cáo dạng ngắn phải <em>nhiều hơn, nhanh hơn, nhất quán hơn</em>')}</h2>
      <p class="lead">${L('Major campaigns land barely a month apart (Tết, 11.11, 12.12), and each needs dozens of localized cuts.', 'Các campaign lớn nối nhau chừng một tháng (Tết, 11.11, 12.12), mà mỗi campaign cần hàng chục bản dựng riêng.')}</p>
      <div class="dcards c4">
        ${dkCard('layers', L('Volume', 'Số lượng'), L('TikTok Shop, Shopee, Facebook Reels, Zalo: every channel, ratio and audience needs its own version.', 'TikTok Shop, Shopee, Facebook Reels, Zalo: mỗi kênh, tỷ lệ khung hình và nhóm khách đều cần một phiên bản riêng.'))}
        ${dkCard('clock', L('Speed', 'Tốc độ'), L('A major campaign every month; trends move faster than shoots and edits can keep up.', 'Mỗi tháng một campaign lớn; xu hướng đổi nhanh hơn nhịp quay và dựng.'))}
        ${dkCard('target', L('Consistency', 'Nhất quán'), L('Every cut must show the same product and the same brand tone.', 'Mọi bản dựng đều phải giữ đúng sản phẩm và tinh thần thương hiệu.'))}
        ${dkCard('coins', L('Cost', 'Chi phí'), L('Casting, shooting and editing each take people, gear and time.', 'Tuyển diễn viên, quay và dựng đều cần nhân lực, thiết bị và thời gian.'))}
      </div>`,
    notes: () => L('Short-form ads need a version per channel, ratio and audience. Major campaigns land about a month apart, volume rises while timelines shrink, and the product and brand tone must stay identical in every cut. The question is whether we can solve all four at once.', 'Quảng cáo dạng ngắn cần một phiên bản cho mỗi kênh, tỷ lệ và nhóm khách. Các campaign lớn nối nhau chừng một tháng, số lượng tăng còn thời hạn rút ngắn, trong khi sản phẩm và tinh thần thương hiệu phải giữ nguyên ở mọi bản dựng. Câu hỏi là liệu có giải quyết được cả bốn bài toán cùng lúc.'),
  },
  wonderclip: {
    name: () => 'WonderClip',
    html: () => {
      const mods = [
        ['sparkles', L('Script analysis', 'Phân tích kịch bản'), L('Raw text into structured shots', 'Văn bản thô thành các cảnh có cấu trúc')],
        ['board', L('Storyboard', 'Storyboard'), L('Shot breakdown and camera moves', 'Phân rã cảnh quay và chuyển động máy quay')],
        ['target', L('Subjects · asset locking', 'Chủ thể · khóa asset'), L('Characters, props, scenes stay consistent', 'Nhân vật, đạo cụ, bối cảnh luôn nhất quán')],
        ['wand', L('Online editing', 'Chỉnh sửa trực tuyến'), L('Edit and preview on a timeline', 'Chỉnh sửa và xem trước trên timeline')],
        ['layers', L('Asset management', 'Quản lý asset'), L('Store and reuse across the team', 'Lưu trữ và tái sử dụng trong toàn đội')],
      ];
      return `
      <div class="kicker">WonderClip</div>
      <h2>${L('From concept to final cut, <em>one platform</em>', 'Từ ý tưởng đến bản dựng cuối, <em>một nền tảng</em>')}</h2>
      <p class="lead">${L('Alibaba Cloud\'s full-cycle AI video creation platform · launched at Alibaba Cloud Summit, May 2026', 'Nền tảng sáng tạo video AI trọn chu trình của Alibaba Cloud · ra mắt tại Alibaba Cloud Summit, tháng 5/2026')}</p>
      <div class="flow5">${mods.map(([ic, b, s], i) => `<div class="fstep bd"><div class="dic">${icon(ic, 26)}</div><span class="n">0${i + 1}</span><b>${b}</b><span>${s}</span></div>`).join('<i class="farrow bd">→</i>')}</div>
      <div class="chiprow">
        <div class="chipbox bd"><div class="lbl2">${L('Models on board', 'Các model tích hợp')}</div><div class="bigchips"><span>Wan</span><span>Qwen-Image</span></div></div>
        <div class="chipbox bd"><div class="lbl2">${L('What it makes', 'Sản phẩm tạo ra')}</div><div class="bigchips muted"><span>${L('Ad creatives', 'Ấn phẩm quảng cáo')}</span><span>${L('E-commerce reels', 'Reels thương mại điện tử')}</span><span>${L('AI micro-dramas', 'Phim ngắn AI')}</span><span>${L('2D/3D motion comics', 'Truyện tranh động 2D/3D')}</span></div></div>
      </div>`;
    },
    notes: () => L('WonderClip puts the whole production chain on one platform: script analysis, storyboard, subject creation with asset locking, online editing and asset management, running on Alibaba models such as Wan and Qwen-Image.', 'WonderClip đưa toàn bộ chuỗi sản xuất lên một nền tảng: phân tích kịch bản, storyboard, tạo chủ thể kèm khóa asset, chỉnh sửa trực tuyến và quản lý asset, chạy trên các model của Alibaba như Wan và Qwen-Image.'),
  },
  modes: {
    name: () => L('Three creative modes', 'Ba chế độ sáng tạo'),
    html: () => `
      <div class="kicker">${L('Creative modes', 'Chế độ sáng tạo')}</div>
      <h2>${L('One engine, <em>three ways to work</em>', 'Một engine, <em>ba cách làm việc</em>')}</h2>
      <div class="dcards c3 fill">
        ${dkCard('board', L('Storyboard mode', 'Chế độ storyboard'), L('Upload a script; the shots and camera moves are planned for you.', 'Tải lên kịch bản; các cảnh quay và chuyển động máy quay được lên kế hoạch tự động.'), '', '', [L('Script → automatic shot breakdown', 'Kịch bản → tự động phân rã cảnh quay'), L('Camera moves per shot', 'Chuyển động máy quay theo từng cảnh'), L('AI micro-dramas · narrative video', 'Phim ngắn AI · video tự sự')])}
        ${dkCard('grid', L('Infinite canvas', 'Canvas vô hạn'), L('Build the production pipeline as nodes, in natural language.', 'Xây pipeline sản xuất dưới dạng các nút, bằng ngôn ngữ tự nhiên.'), 'hl', L('Today\'s demo', 'Demo hôm nay'), [L('The whole production flow on one screen', 'Toàn bộ quy trình sản xuất trên một màn hình'), L('Direct the pipeline in natural language', 'Điều khiển pipeline bằng ngôn ngữ tự nhiên'), L('Ad and e-commerce creative', 'Sáng tạo quảng cáo và thương mại điện tử')])}
        ${dkCard('msg', L('Agent mode', 'Chế độ agent'), L('Several agents collaborate in conversation to finish the video.', 'Nhiều agent phối hợp qua hội thoại để hoàn thiện video.'), '', '', [L('Writer, director and prompt-engineer agents', 'Agent biên kịch, đạo diễn và kỹ sư prompt'), L('Direct and revise in conversation', 'Chỉ đạo và chỉnh sửa qua hội thoại'), L('Multi-agent collaboration', 'Phối hợp đa agent')])}
      </div>
      <p class="lead small bd">${L('Today\'s demo recreates the infinite-canvas approach on the Model Studio API, so you can see exactly what happens at every step.', 'Demo hôm nay tái hiện cách làm canvas vô hạn trên Model Studio API, để quý vị thấy chính xác điều gì xảy ra ở từng bước.')}</p>`,
    notes: () => L('WonderClip offers storyboard, infinite-canvas and agent modes. Infinite canvas is the one built for ads; today we rebuild it on the API so each step can be opened up.', 'WonderClip có các chế độ storyboard, canvas vô hạn và agent. Canvas vô hạn là chế độ dành cho quảng cáo; hôm nay chúng ta dựng lại nó trên API để có thể mở xem từng bước.'),
  },
  modelstudio: {
    name: () => 'Model Studio',
    html: () => {
      const n = CATALOG?.models ? Object.keys(CATALOG.models).length : 0;
      const count = n >= 100 ? n : 270;
      const cols = [
        ['msg', L('Text & vision', 'Văn bản & thị giác'), ['Qwen4-Max', 'Qwen3-VL', 'DeepSeek-V4', 'Kimi-K3', 'GLM-5.3']],
        ['image', L('Image', 'Hình ảnh'), ['Qwen-Image 3.0', 'Qwen-Image-Edit', 'Wan 2.7 Image']],
        ['film', L('Video', 'Video'), ['Wan 3.0', 'Wan 2.7']],
        ['mic', L('Speech', 'Giọng nói'), ['Qwen-Audio 3.x', 'CosyVoice', 'Qwen3-TTS']],
      ];
      return `
      <div class="kicker">Alibaba Cloud Model Studio</div>
      <h2>${L(`<em>${count} models</em> behind one API key`, `<em>${count} model</em> sau một API key`)}</h2>
      <p class="lead">${L('From text to video, every model is called from the same workspace with the same key.', 'Từ văn bản đến video, mọi model đều được gọi từ cùng một workspace với cùng một key.')}</p>
      <div class="dcards c4">${cols.map(([ic, h, list]) => `<div class="dcard bd"><div class="dic">${icon(ic, 28)}</div><h3>${h}</h3><ul>${list.map(x => `<li>${x}</li>`).join('')}</ul></div>`).join('')}</div>
      <div class="strip bd">
        <span>${icon('link', 20)} ${L('OpenAI-compatible API', 'API tương thích OpenAI')}</span>
        <span>${icon('globe', 20)} ${L(`Dedicated workspace endpoint · ${dkRegion()} region`, `Endpoint riêng của workspace · region ${dkRegion()}`)}</span>
        <span>${icon('clock', 20)} ${L('Async tasks · 48h temporary storage', 'Tác vụ bất đồng bộ · lưu trữ tạm 48 giờ')}</span>
        <span>${icon('coins', 20)} ${L('Pay per token, image or second', 'Trả phí theo token, ảnh hoặc giây')}</span>
      </div>`;
    },
    notes: () => L('Model Studio puts all of these behind one key and one workspace. It is OpenAI-compatible, so existing code plugs in, and billing is per token, image or second.', 'Model Studio gom tất cả vào một key và một workspace. API tương thích OpenAI nên code hiện có kết nối được ngay, và tính phí theo token, ảnh hoặc giây.'),
  },
  models: {
    name: () => L('Models in this demo', 'Model trong demo này'),
    html: () => {
      const st = dkRun(), m = dkModels(st);
      const rows = [
        ['concept', m.concept, L('Reads the photo · concept and asset plan', 'Đọc ảnh sản phẩm · ý tưởng và kế hoạch ảnh tham chiếu'), dkPrice(m.concept, 'llm', st)],
        ['assets', m.assets.join(' · '), L('Product-locked edit · character and scene generation', 'Chỉnh sửa giữ nguyên sản phẩm · tạo nhân vật và bối cảnh'), m.assets.map(x => dkPrice(x, 'img', st)).join(' · ')],
        ['story', m.story, L('Shot list · video prompts', 'Danh sách cảnh quay · prompt video'), dkPrice(m.story, 'llm', st)],
        ['video', m.video, m.mode === 'single' ? L('30s single take (multi-shot)', '30 giây một lần quay (đa cảnh)') : L('Shot-by-shot video', 'Video từng cảnh một'), dkPrice(m.video, 'video', st, m.res)],
        ['edit', m.edit || L('Skipped', 'Bỏ qua'), L('Instruction-based video editing', 'Chỉnh sửa video theo câu lệnh'), m.edit ? dkPrice(m.edit, 'video', st, m.editRes) : t('na')],
        ['final', 'ffmpeg', L('Merge · transitions (local)', 'Ghép clip · chuyển cảnh (cục bộ)'), L('Free', 'Miễn phí')],
      ];
      return `
      <div class="kicker">${L('Models in this demo', 'Model trong demo này')}</div>
      <h2>${L('The <em>right model</em> for each step', '<em>Đúng model</em> cho từng bước')}</h2>
      <table class="mm"><thead><tr><th>${L('Step', 'Bước')}</th><th>${L('Model', 'Model')}</th><th>${L('Role', 'Vai trò')}</th><th style="text-align:right">${L('List price', 'Giá niêm yết')}</th></tr></thead>
      <tbody>${rows.map(([id, model, role, p]) => `<tr class="bd" style="--kc:var(--k-${KIND[id]})"><td><span class="step"><span class="dot"></span>${esc(t('n_' + id))}</span></td><td class="model">${esc(model)}</td><td class="role">${role}</td><td>${esc(p)}</td></tr>`).join('')}</tbody></table>`;
    },
    notes: () => L('Each step uses a different model: a vision model to read the photo, an image editor that keeps the product intact, a large language model for the storyboard, then the video and editing models. Prices are the workspace catalog list prices.', 'Mỗi bước dùng một model khác nhau: model thị giác đọc ảnh, model chỉnh sửa ảnh giữ nguyên sản phẩm, model ngôn ngữ lớn lên storyboard, rồi đến model video và chỉnh sửa. Giá là giá niêm yết trong danh mục của workspace.'),
  },
  spotlight: {
    name: () => L('Video model spotlight', 'Tiêu điểm model video'),
    html: () => {
      const st = dkRun(), m = dkModels(st);
      const vid = st.video?.take?.local || st.video?.shots?.find(s => s.local)?.local || st.final?.result?.path;
      const media = vid ? `<div class="vid bd"><video src="${esc(mediaUrl(vid, st.video?.finishedAt))}" muted autoplay loop playsinline></video></div>` : '';
      let kicker, head, big, cap, items;
      if (m.video.startsWith('wan3')) {
        kicker = 'Wan 3.0'; head = L('30 seconds <em>in one take</em>', '30 giây <em>trong một lần quay</em>'); big = L('30s', '30 giây'); cap = L('longest single generation', 'một lần tạo dài nhất');
        items = [L('A multi-shot storyboard in one generation (timestamped shots)', 'Cả storyboard đa cảnh trong một lần tạo (cảnh gắn mốc thời gian)'), L('Up to 10 reference images plus video, audio, documents and web pages', 'Tối đa 10 ảnh tham chiếu, kèm video, âm thanh, tài liệu và trang web'), L('Native audio: music and sound effects generated together', 'Âm thanh gốc: nhạc và hiệu ứng âm thanh tạo cùng lúc'), L('Generate, edit and extend with one model · 480P–1080P', 'Tạo, chỉnh sửa và nối dài bằng một model · 480P–1080P')];
      } else {
        kicker = m.video || 'Wan 2.7'; head = L('Reference-based <em>shot generation</em>', '<em>Tạo cảnh quay</em> từ ảnh tham chiếu'); big = L('15s', '15 giây'); cap = L('longest shot', 'cảnh dài nhất');
        items = [L('Reference images keep people and product intact', 'Ảnh tham chiếu giữ nguyên nhân vật và sản phẩm'), L('Up to 15s per shot', 'Tối đa 15 giây mỗi cảnh'), L('Negative prompts remove unwanted elements', 'Prompt phủ định loại bỏ chi tiết không mong muốn'), L('Shots joined with transitions', 'Các cảnh được ghép bằng chuyển cảnh')];
      }
      return `<div class="spot ${media ? '' : 'novid'}"><div class="spot-l">
        <div class="kicker">${esc(kicker)}</div><h2>${head}</h2>
        <div class="bigwrap bd"><div class="big">${big}</div><span>${cap}</span></div>
        <ul>${items.map(x => `<li class="bd">${icon('check', 24)}<span>${x}</span></li>`).join('')}</ul></div>${media}</div>`;
    },
    notes: () => L('The video comes from Wan 3.0, released in August 2026. It renders a 30-second multi-shot ad in a single generation, music and sound effects included, so there are no stitched seams.', 'Video do Wan 3.0 tạo, ra mắt tháng 8/2026. Model dựng quảng cáo đa cảnh 30 giây trong một lần tạo, kèm nhạc và hiệu ứng âm thanh, nên không có vết ghép.'),
  },
  pipeline: {
    name: () => L('Today\'s workflow', 'Quy trình hôm nay'),
    html: () => {
      const m = dkModels(dkRun());
      const steps = [['brief', L('Photo + direction', 'Ảnh + định hướng')], ['concept', m.concept], ['assets', m.assets.join(' · ')], ['story', m.story], ['video', m.video], ['edit', m.edit || t('na')], ['final', 'ffmpeg']];
      return `
      <div class="kicker">${L('Today\'s workflow', 'Quy trình hôm nay')}</div>
      <h2>${L('Seven nodes, <em>one flow</em>', 'Bảy nút, <em>một luồng</em>')}</h2>
      <div class="pipe">${steps.map(([id, sub], i) => `<div class="pstep bd" style="--kc:var(--k-${KIND[id]})"><div class="pi">${icon(NODE_ICON[id], 34)}</div><b>${i + 1}. ${esc(t('n_' + id))}</b><span>${esc(sub)}</span></div>`).join('')}</div>
      <div class="dcards c3 tight">
        ${dkCard('eye', L('Fully transparent', 'Minh bạch hoàn toàn'), L('Every prompt and every API request and response is shown as is.', 'Mọi prompt, mọi request và response API đều hiển thị nguyên văn.'))}
        ${dkCard('sliders', L('Human in control', 'Con người kiểm soát'), L('Every prompt is editable, and each step is checked before moving on.', 'Mọi prompt đều chỉnh sửa được, và mỗi bước được kiểm tra trước khi đi tiếp.'))}
        ${dkCard('replay', L('Recorded', 'Có bản ghi'), L('Every run is recorded automatically and can be replayed, like now.', 'Mỗi lần chạy đều được ghi lại tự động và có thể phát lại, như lúc này.'))}
      </div>`;
    },
    notes: () => L('Now to the real screen. Seven nodes connect the brief to the final ad, and at each step I will show exactly what was sent to the model and what came back.', 'Bây giờ đến màn hình thật. Bảy nút nối brief với quảng cáo hoàn chỉnh, và ở mỗi bước tôi sẽ cho thấy chính xác những gì đã gửi cho model và những gì trả về.'),
  },
  demo: {
    name: () => L('Live demo', 'Demo trực tiếp'),
    notes: () => {
      const x = DK.demoNode ? dkExplainData(DK.demoNode) : null;
      const base = L('In the recorded replay, → or Space finishes the current step and runs the next; ← steps back one step. Skip demo jumps to the results. Show input → model → output on each node; open </> for the real API request and response.', 'Trong bản ghi phát lại, → hoặc Space hoàn tất bước hiện tại và chạy bước kế; ← lùi một bước. Nút Bỏ qua demo nhảy tới kết quả. Trình bày input → model → output trên từng nút; mở </> để xem request và response API thật.');
      return x ? `${t('n_' + DK.demoNode)}\n${x.tip}\n\n${base}` : base;
    },
  },
  result: {
    name: () => L('Result', 'Kết quả'),
    html: () => {
      const st = dkRun(), r = st.final?.result, tot = dkTotals(st);
      if (!r) return `<div class="kicker">${L('Result', 'Kết quả')}</div><h2>${L('The finished ad', 'Quảng cáo hoàn chỉnh')}</h2>${dkEmpty(L('The finished ad appears here once the demo has run to the end', 'Quảng cáo hoàn chỉnh sẽ hiện ở đây khi demo chạy đến cuối'))}`;
      const photo = st.brief?.images?.[0]?.dataUrl, d = st.concept?.data || {};
      const wide = (st.brief?.ratio || '9:16') === '16:9';
      return `
      <div class="kicker">${L('Result', 'Kết quả')}</div>
      <div class="result ${wide ? 'wide' : ''}">
        <div class="res-in bd">${photo ? `<img src="${esc(photo)}" alt="">` : ''}<span>${L('Input: one product photo', 'Input: một ảnh sản phẩm')}</span><p>“${esc(st.brief?.direction || '')}”</p></div>
        <div class="res-arrow bd">${icon('arrow', 44)}</div>
        <div class="res-video bd"><video src="${esc(mediaUrl(r.path, st.final.finishedAt))}" controls playsinline preload="auto"></video></div>
        <div class="res-meta bd">
          <h2>${esc(d.title || st.brief?.product || '')}</h2>
          ${d.logline ? `<p class="lead">${esc(d.logline)}</p>` : ''}
          <div class="stats">
            <div><b>${parseFloat(r.duration).toFixed(1)}s</b><span>${L('Length', 'Độ dài')}</span></div>
            <div><b>${esc(r.width)}×${esc(r.height)}</b><span>${L('Resolution', 'Độ phân giải')}</span></div>
            <div><b>${fmtDur(tot.ms)}</b><span>${L('Production time (sum of steps)', 'Thời gian sản xuất (tổng các bước)')}</span></div>
            <div><b>${fmtVnd(tot.cost) || t('na')}</b><span>${L('Est. cost (list price)', 'Chi phí ước tính (giá niêm yết)')}</span></div>
          </div>
          ${st.story?.data?.cta ? `<div class="cta">“${esc(st.story.data.cta)}”</div>` : ''}
        </div>
      </div>`;
    },
    notes: () => L('On the left, the entire input: one photo and one line of direction. On the right, the finished 30-second ad. Time and cost are this run’s actual record.', 'Bên trái là toàn bộ input: một ảnh và một dòng định hướng. Bên phải là quảng cáo 30 giây hoàn chỉnh. Thời gian và chi phí là số liệu thật của lần chạy này.'),
  },
  summary: {
    name: () => L('Time and cost', 'Thời gian và chi phí'),
    html: () => {
      const st = dkRun(), tot = dkTotals(st);
      const head = `<div class="kicker">${L('Run summary', 'Tổng kết lần chạy')}</div><h2>${L('Where the <em>time and money</em> went', '<em>Thời gian và tiền</em> đã đi đâu')}</h2>`;
      if (!tot.rows.length) return head + dkEmpty(L('Per-step time and cost appear once the demo has run', 'Thời gian và chi phí từng bước sẽ hiện sau khi demo chạy xong'));
      const max = Math.max(1, ...tot.rows.map(r => r.ms || 0));
      return head + `
      <div class="bars">${tot.rows.map((r, i) => `<div class="brow bd" style="--kc:var(--k-${KIND[r.id]});--d:${i}"><div class="nm"><b>${esc(t('n_' + r.id))}</b><span>${esc(r.model)}</span></div><div class="track"><i style="--w:${((r.ms || 0) / max * 100).toFixed(1)}%"></i></div><div class="tm">${r.ms != null ? fmtDur(r.ms) : t('na')}</div><div class="cs">${fmtVnd(r.cost) || t('na')}</div></div>`).join('')}</div>
      <div class="totals bd"><div><b>${fmtDur(tot.ms)}</b><span>${L('Total production time (sum of steps)', 'Tổng thời gian sản xuất (tổng các bước)')}</span></div><div><b>${fmtVnd(tot.cost, !tot.known) || t('na')}</b><span>${L('Estimated cost · workspace catalog list prices', 'Chi phí ước tính · giá niêm yết trong danh mục workspace')}</span></div></div>
      ${tot.cost != null ? `<p class="vnd-note">${vndNote()}</p>` : ''}`;
    },
    notes: () => L('Most of the time, and most of the money, goes to video generation and editing, which bill per second. The language models that plan and storyboard cost cents.', 'Phần lớn thời gian và tiền nằm ở khâu tạo và chỉnh sửa video, tính phí theo giây. Các model ngôn ngữ lo lên kế hoạch và storyboard chỉ tốn vài xu.'),
  },
  advantages: {
    name: () => L('Why it works', 'Vì sao hiệu quả'),
    html: () => {
      const tot = dkTotals(dkRun());
      return `
      <div class="kicker">${L('Why this approach', 'Vì sao chọn cách làm này')}</div>
      <h2>${L('Fast, affordable and <em>under control</em>', 'Nhanh, tiết kiệm và <em>trong tầm kiểm soát</em>')}</h2>
      <div class="dcards c3">
        <div class="dcard bd"><div class="dic">${icon('coins', 28)}</div><h3>${L('Cost per version', 'Chi phí mỗi phiên bản')}</h3><div class="num">${fmtVnd(tot.cost) || t('na')}</div><p>${L('One 30s version at list price; a new ratio, language or audience costs about the same, with no reshoot.', 'Một bản 30 giây theo giá niêm yết; tỷ lệ, ngôn ngữ hay nhóm khách mới tốn gần như vậy, không cần quay lại.')}</p></div>
        <div class="dcard bd"><div class="dic">${icon('zap', 28)}</div><h3>${L('Speed to market', 'Tốc độ ra thị trường')}</h3><div class="num">${tot.ms ? fmtDur(tot.ms) : t('na')}</div><p>${L('From one photo to a 30-second ad (sum of steps), fast enough for a monthly campaign cycle.', 'Từ một ảnh đến quảng cáo 30 giây (tổng các bước), đủ nhanh cho nhịp campaign mỗi tháng.')}</p></div>
        ${dkCard('shield', L('Control & compliance', 'Kiểm soát & tuân thủ'), L('Every prompt is editable and a person approves each step, so content stays on-brand and auditable before it ships.', 'Mỗi prompt chỉnh sửa được và mỗi bước có người duyệt, nên nội dung bám thương hiệu và kiểm chứng được trước khi phát hành.'))}
        ${dkCard('target', L('Consistency', 'Nhất quán'), L('References built from the product photo keep the same product and people in every cut.', 'Ảnh tham chiếu dựng từ ảnh sản phẩm giữ nguyên sản phẩm và nhân vật trong mọi bản dựng.'))}
        ${dkCard('layers', L('Scale', 'Mở rộng'), L('The same pipeline keeps producing variants per ratio, language and audience.', 'Cùng một pipeline tiếp tục tạo các biến thể theo tỷ lệ, ngôn ngữ và nhóm khách.'))}
        ${dkCard('link', L('Integration', 'Tích hợp'), L('One OpenAI-compatible API connects to existing systems and workflows.', 'Một API tương thích OpenAI kết nối với hệ thống và quy trình sẵn có.'))}
      </div>`;
    },
    notes: () => L('In short: cost per version, speed to market, and control. Re-running the same pipeline produces a new variant by ratio, language or audience for about the same cost, and a person approves every step before it ships; consistency and scale follow from that.', 'Tóm lại: chi phí mỗi phiên bản, tốc độ ra thị trường và kiểm soát. Chạy lại cùng pipeline cho biến thể mới theo tỷ lệ, ngôn ngữ hoặc nhóm khách tốn gần như cũ, và mỗi bước đều có người duyệt trước khi phát hành; nhất quán và khả năng mở rộng đến từ đó.'),
  },
  usecases: {
    name: () => L('Where to apply', 'Ứng dụng ở đâu'),
    html: () => {
      const G = ucGroups(), cur = DK.ucGroup || 'A', g = G[cur];
      const tabs = Object.keys(G).map(k => `<button class="uc-tab bd${k === cur ? ' on' : ''}" data-ucgroup="${k}"><b>${k}</b><span>${G[k].label}</span></button>`).join('');
      const items = g.items.map((it, i) => `<div class="uc-item bd"><span class="uc-n">${i + 1}</span><div><b>${it.t}${it.demo ? ` <em class="uc-demo">${L('demoed', 'đã demo')}</em>` : ''}</b>${it.d ? `<p>${it.d}</p>` : ''}</div></div>`).join('');
      return `
      <div class="kicker">${L('Where to apply', 'Ứng dụng ở đâu')}</div>
      <h2>${L('One pipeline, <em>many jobs</em>', 'Một pipeline, <em>nhiều việc</em>')}</h2>
      <p class="lead small">${L('Pick a group to see concrete uses. Today\'s demo is the professional product intro.', 'Chọn một nhóm để xem ứng dụng cụ thể. Demo hôm nay là video giới thiệu sản phẩm chuyên nghiệp.')}</p>
      <div class="uc-tabs">${tabs}</div>
      <div class="uc-grid">${items}</div>`;
    },
    notes: () => L('Concrete applications grouped by team: e-commerce selling, marketing content, and media production. The demo you just saw is the professional product intro under marketing. Every use reuses the same pipeline.', 'Các ứng dụng cụ thể nhóm theo đội: bán hàng sàn TMĐT, nội dung marketing và quay dựng media. Demo vừa xem là video giới thiệu sản phẩm chuyên nghiệp thuộc nhóm marketing. Mỗi ứng dụng đều tái dùng cùng pipeline.'),
  },
  aidge: {
    name: () => L('Three pillars, one core model', 'Ba trụ cột, một model lõi'),
    html: () => {
      const tot = dkTotals(dkRun());
      const n = CATALOG?.models ? Object.keys(CATALOG.models).length : 270;
      const count = n >= 100 ? n : 270;
      const feat = rows => rows.map(([ic, b, sub]) => `
        <div class='ag-svc'><span class='dic'>${icon(ic, 18)}</span><div class='ag-svc-t'><b>${b}</b><span>${sub}</span></div></div>`).join('');
      const wc = feat([
        ['board', L('Storyboard mode', 'Chế độ storyboard'), L('Script to shot breakdown', 'Kịch bản thành phân rã cảnh')],
        ['grid', L('Infinite canvas', 'Canvas vô hạn'), L('Node pipeline in natural language', 'Pipeline node bằng ngôn ngữ tự nhiên')],
        ['msg', L('Agent mode', 'Chế độ agent'), L('Multi-agent collaboration', 'Phối hợp đa agent')],
        ['layers', L('Team asset library', 'Kho asset nhóm'), L('White-label · batch production', 'White-label · sản xuất hàng loạt')],
      ]);
      const ms = feat([
        ['package', L(`${count} models`, `${count} model`), L('Text · image · video · speech', 'Văn bản · ảnh · video · giọng nói')],
        ['link', L('OpenAI-compatible', 'Tương thích OpenAI'), L('Existing code plugs in', 'Code hiện có kết nối ngay')],
        ['coins', L('Pay as you go', 'Trả theo mức dùng'), L('Per token, image or second', 'Theo token, ảnh hoặc giây')],
        ['globe', L('Singapore region', 'Region Singapore'), L('Dedicated workspace endpoint', 'Endpoint riêng của workspace')],
      ]);
      const svc = aidgeServices().map(s => `
        <div class='ag-svc'><span class='dic'>${icon(s.ic, 18)}</span><div class='ag-svc-t'><b>${s.name}</b><span>${fmtVndAmount(s.usd * VND_PER_USD)} · ${s.pack}</span></div><span class='ag-svc-price'>${fmtVndAmount(s.perVnd * VND_PER_USD)}<i>/${s.unit}</i></span></div>`).join('');
      return `
      <div class='kicker'>${L('From demo to production', 'Từ demo đến sản xuất')}</div>
      <h2>${L('One core model, <em>three pillars</em>', 'Một model lõi, <em>ba trụ cột</em>')}</h2>
      <p class='lead small'>${L('Qwen4-Max orchestrates the pipeline end to end. Three pillars carry it from the demo shown today to production at scale.', 'Qwen4-Max điều phối pipeline từ đầu đến cuối. Ba trụ cột đưa nó từ demo hôm nay đến sản xuất quy mô lớn.')}</p>
      <div class='ag-band bd'><div class='dic'>${icon('cpu', 28)}</div><div><b>${L('Qwen4-Max · the core model of Model Studio and WonderClip', 'Qwen4-Max · model lõi của Model Studio và WonderClip')}</b><p>${L('One frontier model plans the work, calls models and packaged services, audits every asset against the brief and edits until campaign-ready.', 'Một model đầu bảng lập kế hoạch, gọi model và dịch vụ đóng gói, soát xét từng asset theo brief và chỉnh sửa đến khi đạt chuẩn phát hành.')}</p></div></div>
      <div class='dcards c3 ag-pillars'>
        <div class='dcard bd hl'><span class='ag-star' title='${L('Priority', 'Ưu tiên')}'>${icon('star', 22)}</span><h3>${icon('users', 18)} ${L('WonderClip platform', 'Nền tảng WonderClip')}</h3>
          <p class='ag-sub'>${L('Full-cycle AI video platform', 'Nền tảng video AI trọn chu trình')}</p>
          ${wc}
          <div class='cardnote'>${L('Full-stack API coming soon', 'API full-stack sắp ra mắt')}</div></div>
        <div class='dcard bd'><h3>${icon('cpu', 18)} Model Studio API</h3>
          <p class='ag-sub'>${L('One API key for every model', 'Một API key cho mọi model')}</p>
          ${ms}
          ${tot.cost != null ? `<div class='cardnote'>${L(`Today's run · one 30s ad ${fmtVnd(tot.cost)} at list price`, `Lần chạy hôm nay · một quảng cáo 30 giây ${fmtVnd(tot.cost)} theo giá niêm yết`)}</div>` : ''}</div>
        <div class='dcard bd'><h3>${icon('package', 18)} ${L('Aidge packaged services', 'Dịch vụ đóng gói Aidge')}</h3>
          <p class='ag-sub'>${L('Prepaid packs · one-year validity', 'Gói trả trước · hiệu lực một năm')}</p>
          ${svc}
          <div class='cardnote'>${L('Per-image / per-second prices, rounded VND', 'Giá mỗi ảnh / mỗi giây, VND làm tròn')}</div></div>
      </div>
      <div class='vnd-note'>${L('Aidge pack prices', 'Giá gói Aidge')} · ${vndNote()}</div>`;
    },
    notes: () => L('One core model, three pillars. Qwen4-Max is the frontier model at the center of both Model Studio and WonderClip: it plans the work, calls models and packaged services, audits every asset against the brief and edits until campaign-ready. Pillar one, WonderClip, is the priority: a white-label platform with team workspaces, batch production and storyboard, canvas and agent modes, with a full-stack API on the way. Pillar two, the Model Studio API, is the pay-as-you-go path you can start on today; the demoed 30-second ad cost the amount shown at list price. Pillar three, Aidge, packages matured e-commerce AI into prepaid packs valid for one year: Image Translation Pro, Video Translation, Object Removal and Smart Cutout, priced per image or per second in rounded VND. Same control loop as the demo, with packaged building blocks.', 'Một model lõi, ba trụ cột. Qwen4-Max là model đầu bảng nằm ở trung tâm của cả Model Studio và WonderClip: lập kế hoạch, gọi model và dịch vụ đóng gói, soát xét từng asset theo brief và chỉnh sửa đến khi đạt chuẩn phát hành. Trụ cột một, WonderClip, là ưu tiên: nền tảng white-label với workspace nhóm, sản xuất hàng loạt và các chế độ storyboard, canvas, agent, sắp có API full-stack. Trụ cột hai, Model Studio API, là hướng trả theo mức dùng có thể bắt đầu ngay hôm nay; quảng cáo 30 giây trong demo có chi phí như hiển thị theo giá niêm yết. Trụ cột ba, Aidge, đóng gói các AI TMĐT đã trưởng thành thành gói trả trước hiệu lực một năm: Dịch ảnh Pro, Dịch video, Xóa vật thể và Tách nền thông minh, tính giá mỗi ảnh hoặc mỗi giây bằng VND làm tròn. Đúng vòng lặp kiểm soát như demo, với các khối xây dựng đóng gói sẵn.'),
  },
  vision: {
    name: () => L('The vision', 'Tầm nhìn'),
    html: () => {
      const cards = visionStages().map(v => `
        <div class="dcard bd vs-card ${v.cls}${v.forecast ? ' forecast' : ''}"><span class="badge ${v.cls}">${v.badge}</span>
        <span class="vs-tag">${v.tag}</span>
        <div class="num">${fmtVndAmount(v.vnd)}</div>
        <div class="vs-bars">
          <div class="vs-brow"><span>${icon('users', 14)} ${L('People', 'Nhân lực')}</span><span class="vs-track"><i style="width:${Math.round(v.pN / 6 * 100)}%"></i></span><b>${v.people}</b></div>
          <div class="vs-brow"><span>${icon('clock', 14)} ${L('Days', 'Ngày')}</span><span class="vs-track"><i style="width:${Math.round(v.dN / 14 * 100)}%"></i></span><b>${v.days}</b></div>
          <div class="vs-brow"><span>${icon('coins', 14)} ${L('Cost', 'Chi phí')}</span><span class="vs-track"><i style="width:${v.cPct}%"></i></span><b>${v.cPct}%</b></div>
        </div>
        <p>${v.roles}</p>
        <p class="vs-note">${v.note}</p></div>`).join('');
      return `
      <div class="kicker">${L('The vision', 'Tầm nhìn')}</div>
      <h2>${L('From six people to <em>one AI Creative Director</em>', 'Từ sáu người đến <em>một AI Creative Director</em>')}</h2>
      <p class="lead small">${L('The same batch of 30 campaign variants under three operating models. Costs at Vietnam agency and production market rates.', 'Cùng một lô 30 biến thể campaign với ba mô hình vận hành. Chi phí theo mặt bằng giá agency và production tại Việt Nam.')}</p>
      <div class="dcards c3 vs-cards">${cards}</div>
      <div class="vnd-note">${L('People, days and cost bars are relative to the manual baseline (100%); cost is per 30-variant batch.', 'Thanh nhân lực, ngày và chi phí tính tương đối so với mô hình thủ công (100%); chi phí cho mỗi lô 30 biến thể.')}</div>
      <div class="strip"><span>${icon('chart', 18)} ${L('Gross margin +35% → +60%', 'Biên lợi nhuận gộp +35% → +60%')}</span><span>${icon('clock', 18)} ${L('12–14 days → 1 day per batch', '12–14 ngày → 1 ngày mỗi lô')}</span><span>${icon('users', 18)} ${L('6 people → 1 director', '6 người → 1 director')}</span></div>`;
    },
    notes: () => L('The direction of travel, priced at Vietnam agency and production market rates for the same 30-variant batch. Mid-2025, manual: 6 people, 12–14 days, 45.000.000 ₫. Oct 2026, agentic AI: 2 people, 3–4 days, 15.500.000 ₫, 65.5% less. Oct 2027 forecast: one AI Creative Director orchestrating agents, 1 day, 6.500.000 ₫, 85.5% less. Gross margin rises from +35% to +60%; people move from repeating edits to ideas, hooks and distribution strategy.', 'Hướng dịch chuyển, tính theo mặt bằng giá agency và production Việt Nam cho cùng lô 30 biến thể. Giữa 2025, thủ công: 6 người, 12–14 ngày, 45.000.000 ₫. 10/2026, agentic AI: 2 người, 3–4 ngày, 15.500.000 ₫, giảm 65,5%. Dự phóng 10/2027: một AI Creative Director điều phối agent, 1 ngày, 6.500.000 ₫, giảm 85,5%. Biên lợi nhuận gộp tăng từ +35% lên +60%; con người chuyển từ lặp thao tác dựng sang ý tưởng, hook và chiến lược phân phối.'),
  },
  closing: {
    name: () => L('Closing', 'Kết thúc'),
    html: () => {
      const tot = dkTotals(dkRun());
      const chips = [L('One photo → a 30s ad', 'Một ảnh → quảng cáo 30 giây')];
      if (tot.ms) chips.push(L(`${fmtDur(tot.ms)} to make`, `Tạo trong ${fmtDur(tot.ms)}`));
      if (tot.cost != null) chips.push(L(`about ${fmtVnd(tot.cost)}`, `khoảng ${fmtVnd(tot.cost)}`));
      chips.push(L('Every step open · replayable', 'Mọi bước đều mở xem được · phát lại được'));
      return `
      <div class="kicker">WonderClip × Model Studio</div>
      <h1>${L('Thank you', 'Cảm ơn')}</h1>
      <p class="lead">Q&amp;A</p>
      <div class="recap">${chips.map(c => `<span class="bd">${c}</span>`).join('')}</div>`;
    },
    notes: () => L('Thank you, happy to take questions. I can jump back to the canvas and reopen any step’s prompt or API response.', 'Xin cảm ơn, rất sẵn lòng trả lời câu hỏi. Tôi có thể quay lại canvas và mở lại prompt hoặc response API của bất kỳ bước nào.'),
  },
};

/* step captions shown over the canvas during the demo */
function dkExplainData(id) {
  const m = dkModels(dkRun()), single = m.mode === 'single';
  const X = {
    brief: { model: '', what: L('The only inputs are one product photo and a one-line direction. No casting, shoot or location.', 'Input duy nhất là một ảnh sản phẩm và một dòng định hướng. Không cần tuyển diễn viên, quay phim hay địa điểm.'),
      wc: L('Project setup · brief', 'Thiết lập dự án · brief'), why: L('Inputs anyone can prepare', 'Input ai cũng chuẩn bị được'),
      tip: L('Start by pointing at the photo and the direction in the brief node.', 'Bắt đầu bằng cách chỉ vào ảnh và dòng định hướng trong nút brief.') },
    concept: { model: m.concept, what: L('A vision-language model looks at the product photo and writes the concept, audience, mood, palette and reference-asset plan as JSON.', 'Model thị giác-ngôn ngữ xem ảnh sản phẩm và viết ý tưởng, khán giả, không khí, bảng màu và kế hoạch ảnh tham chiếu dưới dạng JSON.'),
      wc: L('Intelligent script analysis', 'Phân tích kịch bản thông minh'), why: L('The first creative meeting, in seconds', 'Cuộc họp sáng tạo đầu tiên, chỉ trong vài giây'),
      tip: L('Show the JSON streaming in, then walk through the title, palette and asset plan.', 'Cho xem JSON chạy dần, rồi đi qua tiêu đề, bảng màu và kế hoạch ảnh tham chiếu.') },
    assets: { model: m.assets.join(' · '), what: L('Edits the product photo into a hero image that keeps the label, shape and colors, and generates character and scene references.', 'Chỉnh ảnh sản phẩm thành ảnh hero giữ nguyên nhãn, hình dáng và màu sắc, đồng thời tạo ảnh tham chiếu nhân vật và bối cảnh.'),
      wc: L('Subject creation · asset locking', 'Tạo chủ thể · khóa asset'), why: L('The same product and people in every cut', 'Cùng một sản phẩm và nhân vật trong mọi bản dựng'),
      tip: L('Click the A1 product image to enlarge it and compare it with the original photo.', 'Bấm vào ảnh sản phẩm A1 để phóng to và so với ảnh gốc.') },
    story: { model: m.story, what: L('Writes the shot list with camera, sound and the references each shot uses. Every prompt stays editable.', 'Viết danh sách cảnh quay kèm máy quay, âm thanh và ảnh tham chiếu mỗi cảnh dùng. Mọi prompt vẫn chỉnh sửa được.'),
      wc: L('Storyboard generation', 'Tạo storyboard'), why: L('Creative intent in words the model follows', 'Ý đồ sáng tạo thành câu chữ model làm theo'),
      tip: L('Point out reference tags like [A1]; the video step turns them into Image 1.', 'Chỉ ra các thẻ tham chiếu như [A1]; bước video sẽ chuyển chúng thành Image 1.') },
    video: { model: `${m.video} · ${single ? t('take') : t('modeShots')}`,
      what: single ? L('Generates the whole multi-shot ad in one pass from the reference images and timestamped shot prompts, with music and sound effects.', 'Tạo toàn bộ quảng cáo đa cảnh trong một lần từ ảnh tham chiếu và prompt cảnh gắn mốc thời gian, kèm nhạc và hiệu ứng âm thanh.')
        : L('Generates each shot from its reference images; shots are joined with transitions at the end.', 'Tạo từng cảnh từ ảnh tham chiếu riêng; cuối cùng các cảnh được ghép bằng chuyển cảnh.'),
      wc: L('Shot generation', 'Tạo cảnh quay'), why: single ? L('Seamless scenes and one continuous music track', 'Các cảnh liền mạch và một bản nhạc xuyên suốt') : L('Compare models and settings shot by shot', 'So sánh model và thiết lập theo từng cảnh'),
      tip: L('The timer shows the real generation time. Play the video once it is done.', 'Đồng hồ hiển thị thời gian tạo thật. Phát video ngay khi hoàn tất.') },
    edit: { model: m.edit || L('Skipped', 'Bỏ qua'), what: L('Edits color and style from an instruction; clips are cut at shot boundaries to fit the model, edited, and rejoined under the original audio.', 'Chỉnh màu và phong cách theo câu lệnh; clip được cắt theo ranh giới cảnh cho vừa giới hạn của model, chỉnh sửa, rồi ghép lại dưới nền âm thanh gốc.'),
      wc: L('Online editing', 'Chỉnh sửa trực tuyến'), why: L('A new look without a reshoot', 'Diện mạo mới không cần quay lại'),
      tip: L('Play the original and the edited segment side by side.', 'Phát đoạn gốc và đoạn đã chỉnh cạnh nhau để so sánh.') },
    final: { model: 'ffmpeg', what: L('Merges the clips into one MP4 and summarizes time and estimated cost per step.', 'Ghép các clip thành một file MP4 và tổng kết thời gian, chi phí ước tính từng bước.'),
      wc: L('Timeline preview · asset management', 'Xem trước timeline · quản lý asset'), why: L('A ready-to-use file and transparent cost', 'File dùng ngay và chi phí minh bạch'),
      tip: L('Show the timeline and the run summary, then the next slide shows the result full size.', 'Cho xem timeline và tổng kết lần chạy, rồi slide kế tiếp chiếu kết quả ở cỡ lớn.') },
  };
  return X[id];
}

/* ---------------------------------------------------------------------
   DOM: overlay, control bar, caption card, setup dialog, top-bar button
   --------------------------------------------------------------------- */
function dkBuild() {
  document.body.insertAdjacentHTML('beforeend', `
<div id="deck" hidden><div class="deck-stage" id="deckStage"></div><div class="deck-black" id="deckBlack" hidden></div></div>
<div class="deck-bar" id="deckBar" hidden>
  <button class="btn icon ghost" id="dkPrev"></button><span class="dk-count" id="dkCount"></span><button class="btn icon ghost" id="dkNext"></button>
  <div class="dk-prog"><i id="dkProg"></i></div>
  <button class="btn ghost sm" id="dkSkip"></button><button class="btn ghost sm" id="dkNotes"></button><button class="btn ghost sm" id="dkFull"></button><button class="btn ghost sm" id="dkExit"></button>
</div>
<div id="explainer" hidden></div>
<div class="modal" id="deckSetup" hidden><div class="modal-card wide">
  <div class="modal-head"><h3 id="dkSetupTitle"></h3><button class="btn icon ghost" id="dkSetupClose"></button></div>
  <div class="modal-body">
    <div class="note" id="dkSetupNote"></div>
    <div class="rec-list" id="dkRecList"></div>
    <div class="field"><label id="dkSpeedLbl"></label><select id="dkSpeed"></select></div>
    <div class="note" id="dkKeys"></div>
  </div>
  <div class="modal-foot"><span class="grow"></span><button class="btn ghost" id="dkCancel"></button><button class="btn primary" id="dkStart"></button></div>
</div></div>`);
  const b = document.createElement('button');
  b.className = 'btn deckbtn'; b.id = 'btnDeck';
  $('.topbar .actions').prepend(b);

  b.onclick = dkOpenSetup;
  $('#dkSetupClose').onclick = $('#dkCancel').onclick = () => { $('#deckSetup').hidden = true; };
  $('#dkStart').onclick = dkStart;
  $('#dkPrev').onclick = dkPrev; $('#dkNext').onclick = dkNext;
  $('#dkSkip').onclick = dkSkipDemo;
  $('#dkExit').onclick = dkExit; $('#dkNotes').onclick = dkOpenNotes;
  $('#dkFull').onclick = () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); else document.documentElement.requestFullscreen().catch(() => {}); };
  $('#dkRecList').addEventListener('click', e => {
    const c = e.target.closest('[data-pick]'); if (!c) return;
    DK.pick = c.dataset.pick;
    $$('#dkRecList .rec').forEach(x => x.classList.toggle('sel', x === c));
  });
  addEventListener('resize', () => { if (DK.on) dkFit(); });
  $('#deckStage').addEventListener('click', e => {
    const g = e.target.closest('[data-ucgroup]');
    if (g && DK.beats[DK.i] === 'usecases') { DK.ucGroup = g.dataset.ucgroup; dkShowSlide('usecases', 0); const nb = $('#deckStage').querySelector('[data-ucgroup="' + DK.ucGroup + '"]'); if (nb) nb.focus(); }
  });
  document.addEventListener('mousemove', () => {
    if (!DK.on) return;
    const bar = $('#deckBar'); bar.classList.remove('idle');
    clearTimeout(DK.barT); DK.barT = setTimeout(() => { if (DK.beats[DK.i] !== 'demo') bar.classList.add('idle'); }, 2500);
  });
  document.addEventListener('wc:node', e => { if (DK.on && DK.beats[DK.i] === 'demo') { DK.demoNode = e.detail.id; dkExplain(e.detail.id); dkSyncNotes(); } });
  document.addEventListener('wc:wait', e => { if (DK.on) dkHint(e.detail.id); });
  document.addEventListener('wc:i18n', () => {
    dkLabels();
    if (!DK.on) return;
    if (DK.beats[DK.i] === 'demo') { if (!$('#explainer').hidden) dkExplain(DK.demoNode || 'brief', DK.demo === 'done'); }
    else dkShowSlide(DK.beats[DK.i], 0);
    dkSyncNotes();
  });
  document.addEventListener('keydown', dkKey, true);
  window.DK_API = { next: dkNext, prev: dkPrev, startedAt: () => DK.startedAt };
  dkLabels();
}
function dkLabels() {
  $('#btnDeck').innerHTML = `${icon('present', 14)} <span class="lbl-hide">${L('Present', 'Thuyết trình')}</span>`;
  $('#btnDeck').title = L('Start the slides + demo presentation', 'Bắt đầu bài thuyết trình slide + demo');
  $('#dkPrev').innerHTML = icon('arrow', 15); $('#dkPrev').style.transform = 'scaleX(-1)';
  $('#dkNext').innerHTML = icon('arrow', 15);
  $('#dkSkip').innerHTML = `${icon('next', 14)} ${L('Skip demo → results', 'Bỏ qua demo → kết quả')}`;
  $('#dkNotes').textContent = L('Notes (N)', 'Ghi chú (N)');
  $('#dkFull').textContent = L('Fullscreen', 'Toàn màn hình');
  $('#dkExit').textContent = L('Exit (Esc)', 'Thoát (Esc)');
  $('#dkSetupTitle').textContent = L('Start the presentation', 'Bắt đầu thuyết trình');
  $('#dkSetupNote').textContent = L('Slides and the canvas demo run as one flow. Pick the run used for the demo and the result slides.', 'Slide và demo canvas chạy như một luồng liền mạch. Chọn bản ghi dùng cho demo và các slide kết quả.');
  $('#dkSpeedLbl').textContent = t('replaySpeed');
  $('#dkSpeed').innerHTML = [['present', t('sp_present')], ['1', t('sp_1')], ['5', t('sp_5')], ['20', t('sp_20')]].map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');
  $('#dkSpeed').value = DK.speed;
  $('#dkKeys').textContent = SHARE
    ? L('Keys: → Space PageDown Enter = next / ← PageUp = back / L = language / Esc = exit', 'Phím: → Space PageDown Enter = tiếp / ← PageUp = lùi / L = ngôn ngữ / Esc = thoát')
    : L('Keys: → Space PageDown Enter = next / ← PageUp = back / N = notes / B = blank screen / L = language / Esc = exit', 'Phím: → Space PageDown Enter = tiếp / ← PageUp = lùi / N = ghi chú / B = màn hình trống / L = ngôn ngữ / Esc = thoát');
  $('#dkCancel').textContent = t('cancel');
  $('#dkStart').textContent = L('Start', 'Bắt đầu');
}

/* ---------------------------------------------------------------------
   Setup → start → navigate → exit
   --------------------------------------------------------------------- */
async function dkOpenSetup() {
  if (REPLAY || autoRunning) return;
  const list = $('#dkRecList');
  list.innerHTML = '<div class="note">…</div>';
  $('#deckSetup').hidden = false;
  let recs = SHARE ? SHARE.runs : [];
  if (!SHARE) try { recs = (await (await fetch('/canvas/api/runs', { cache: 'no-store' })).json()).runs || []; } catch {}
  const liveOk = apiReady() && briefComplete();
  const items = recs.map(r => `
    <button class="rec" data-pick="${esc(r.runId)}">
      ${r.thumb ? `<img src="${esc(r.thumb)}" alt="">` : `<span class="ph0">${icon('film', 20)}</span>`}
      <span class="meta"><b>${esc(r.title)}</b><span>${esc(r.video || '')} · ${fmtDur(r.totalMs || 0)}${r.cost != null ? ' · ' + fmtMoney(r.cost) : ''} · ${new Date(r.savedAt).toLocaleString()}</span></span>
      <span class="tag ${r.complete ? 'scene' : ''}">${r.complete ? t('complete') : t('partial')}</span>
    </button>`);
  if (!SHARE) items.push(`<button class="rec" data-pick="__live__" ${liveOk ? '' : 'disabled'}><span class="ph0">${icon('zap', 20)}</span><span class="meta"><b>${L('Live run', 'Chạy trực tiếp')}</b><span>${liveOk ? L('Calls the real API with the current workspace brief (generation costs apply)', 'Gọi API thật với brief hiện tại của workspace (phát sinh chi phí tạo)') : L('Needs API settings and a brief (photo + direction)', 'Cần cài đặt API và brief (ảnh + định hướng)')}</span></span></button>`);
  items.push(`<button class="rec" data-pick="__none__"><span class="ph0">${icon('present', 20)}</span><span class="meta"><b>${L('Slides only', 'Chỉ slide')}</b><span>${L('Run the slides without the demo (rehearsal)', 'Chạy slide không kèm demo (diễn tập)')}</span></span></button>`);
  list.innerHTML = items.join('');
  const first = (SHARE && recs.find(r => r.runId === SHARE.run)) || recs.find(r => r.complete) || recs[0];
  DK.pick = first ? first.runId : (liveOk && !SHARE ? '__live__' : '__none__');
  $$('#dkRecList .rec').forEach(x => x.classList.toggle('sel', x.dataset.pick === DK.pick));
}
async function dkStart() {
  const pick = DK.pick;
  if (!pick) return;
  document.documentElement.requestFullscreen?.().catch(() => {});   // must happen inside the click
  DK.speed = $('#dkSpeed').value;
  DK.source = pick === '__live__' ? 'live' : pick === '__none__' ? 'none' : 'rec';
  DK.runId = DK.source === 'rec' ? pick : null;
  DK.rec = SHARE && SHARE.rec && SHARE.rec.runId === pick ? SHARE.rec : null;
  if (DK.source === 'rec' && !DK.rec) {
    try {
      const r = await fetch(`/canvas/output/${encodeURIComponent(pick)}/run.json`, { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      DK.rec = wcSanitizeRecording(await r.json());
      if (!DK.rec) throw new Error('invalid recording');
    } catch (e) { toast(`${t('loadFail')}: ${e.message}`, 'bad'); return; }
  }
  // keep the share views and the navbar picker on the run the presentation actually uses
  if (SHARE && DK.source === 'rec' && DK.rec) {
    SHARE.run = pick; SHARE.rec = DK.rec;
    lsSet('wc-deck-run', pick);
    if (typeof fillShareNav === 'function') fillShareNav();
  }
  $('#deckSetup').hidden = true;
  if (REPLAY) exitReplay();
  Object.assign(DK, { on: true, i: 0, demo: 'idle', demoNode: null, startedAt: Date.now() });
  DK.beats = DK.source === 'none' ? DECK_ORDER.filter(b => b !== 'demo') : DECK_ORDER.slice();
  window.DECK_ON = true;
  document.body.classList.add('deck-on');
  $('#deckBar').hidden = false;
  dkShowDeck();
  dkGo(0, 1);
}
function dkGo(i, dir) {
  i = clamp(i, 0, DK.beats.length - 1);
  const from = DK.beats[DK.i];
  // leaving the demo mid-run, or backing out of it, resets it so the next visit plays it from the start;
  // stepping back from the result slides into a finished demo just shows the finished canvas again
  if (from === 'demo' && DK.beats[i] !== 'demo' && (DK.demo === 'running' || (i < DK.i && DK.demo !== 'idle'))) dkAbortDemo();
  DK.i = i;
  const beat = DK.beats[i];
  if (beat === 'demo') { dkEnterDemo(); return; }
  if ($('#deck').hidden) dkShowDeck();
  dkShowSlide(beat, dir);
}
function dkNext() {
  if (!DK.on) return;
  if (DK.beats[DK.i] === 'demo') {
    if (DK.demo === 'running') { if (pendingNext) advance(); else skipReplayStep(); return; }
    if (DK.demo !== 'done') return;
  }
  if (DK.i < DK.beats.length - 1) dkGo(DK.i + 1, 1);
}
function dkPrev() {
  if (!DK.on || DK.i === 0) return;
  if (DK.beats[DK.i] === 'demo' && DK.demo === 'running') { dkStepBack(); return; }
  dkGo(DK.i - 1, -1);
}
// Left inside the demo: re-replay fast-forwarded to the previous step and pause there; at the first step, leave the demo.
async function dkStepBack() {
  const target = (REPLAY?.stepIdx ?? 0) - 1;
  if (!REPLAY || target < 0) { dkGo(DK.i - 1, -1); return; }
  dkAbortDemo();
  await dkEnterDemo(target);
}
// Skip button: fast-forward the whole demo, then land on the result slide.
async function dkSkipDemo() {
  if (!DK.on || DK.beats[DK.i] !== 'demo') return;
  if (DK.demo === 'running') {
    const gen = DK.demoGen;
    if (REPLAY) {
      skipReplayAll();
      try { await DK.demoRun; } catch {}
      if (DK.demoGen !== gen) return;
      DK.demo = 'done';
    } else { dkAbortDemo(); }
  }
  const ri = DK.beats.indexOf('result');
  if (ri >= 0) dkGo(ri, 1); else dkNext();
}
function dkExit() {
  if (!DK.on) return;
  if (DK.demo === 'running') dkAbortDemo();
  if (REPLAY) exitReplay();
  Object.assign(DK, { on: false, demo: 'idle', demoNode: null });
  window.DECK_ON = false;
  if (DK.prevFollow != null) { followOn = DK.prevFollow; DK.prevFollow = null; }
  $('#deck').hidden = true; $('#deckBar').hidden = true; $('#explainer').hidden = true; $('#deckBlack').hidden = true;
  document.body.classList.remove('deck-on', 'deck-demo');
  window.FOCUS_INSET_LEFT = 0;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  if (DK.notes && !DK.notes.closed) DK.notes.close();
  applyI18n();
}
function dkKey(e) {
  if (!DK.on || e.ctrlKey || e.metaKey || e.altKey) return;
  const sn = $('#snMenuList'); if (sn && !sn.hidden) return;   // the views menu owns the keyboard while open
  const sd = $('#snDemoList'); if (sd && !sd.hidden) return;   // same for the demo picker
  if (e.target.closest('input, textarea, select') || !$('#modal').hidden) return;
  const k = e.key;
  if ((k === 'Enter' || k === ' ') && e.target.closest('button')) return;   // focused buttons activate natively
  let handled = true;
  if (['ArrowRight', 'PageDown', ' ', 'Enter', 'ArrowDown'].includes(k)) dkNext();
  else if (['ArrowLeft', 'PageUp', 'Backspace', 'ArrowUp'].includes(k)) dkPrev();
  else if (k === 'Escape') dkExit();
  else if (k === 'Home') dkGo(0, -1);
  else if (k === 'End') dkGo(DK.beats.length - 1, 1);
  else if ((k === 'n' || k === 'N') && !SHARE) dkOpenNotes();   // the shared demo has no presenter notes
  else if (k === 'b' || k === 'B' || k === '.') $('#deckBlack').hidden = !$('#deckBlack').hidden;
  else if (k === 'l' || k === 'L') { LANG = LANG === 'en' ? 'vi' : 'en'; lsSet('wc-lang', LANG); buildAll(); setRunText(); }
  else if (DK.beats[DK.i] === 'demo' && /^[1-7]$/.test(k)) focusNode(ORDER[Number(k) - 1], true);
  else handled = false;
  if (handled) { e.preventDefault(); e.stopPropagation(); }
}

/* ---------------------------------------------------------------------
   Slides on the 1600×900 stage
   --------------------------------------------------------------------- */
function dkFit() {
  const k = Math.min(innerWidth / 1600, innerHeight / 900);
  $('#deckStage').style.transform = `translate(-50%, -50%) scale(${k})`;
}
function dkShowDeck() {
  $('#deck').hidden = false; $('#explainer').hidden = true;
  document.body.classList.remove('deck-demo');
  window.FOCUS_INSET_LEFT = 0;
  dkFit();
}
function dkShowSlide(id, dir) {
  const s = SLIDES[id], stage = $('#deckStage');
  stage.innerHTML = `<div class="slide s-${id} ${dir ? 'enter' : ''}">${s.html()}<div class="foot"><span>WonderClip Ads · Alibaba Cloud Model Studio</span><span>${DK.i + 1} / ${DK.beats.length}</span></div></div>`;
  $$('.bd', stage).forEach((el, i) => { if (!el.style.getPropertyValue('--d')) el.style.setProperty('--d', i); });
  // the result slide plays the ad with sound (the key press counts as the user gesture)
  const v = $('.s-result video', stage); if (v) v.play().catch(() => {});
  dkBar(); dkSyncNotes();
}
function dkBar() {
  const n = DK.beats.length, beat = DK.beats[DK.i];
  $('#dkSkip').hidden = beat !== 'demo';
  $('#dkCount').textContent = `${DK.i + 1} / ${n}${beat === 'demo' ? ' · DEMO' : ''}`;
  $('#dkProg').style.width = `${((DK.i + 1) / n) * 100}%`;
  $('#deckBar').classList.remove('idle');
}

/* ---------------------------------------------------------------------
   Demo beat: the canvas itself, driven by the same keys
   --------------------------------------------------------------------- */
async function dkEnterDemo(seek) {
  const gen = ++DK.demoGen;
  $('#deck').hidden = true;
  document.body.classList.add('deck-demo');
  window.FOCUS_INSET_LEFT = 520;   // keep focused nodes clear of the caption card (480px + margins)
  if (DK.prevFollow == null) DK.prevFollow = followOn;
  followOn = true;
  dkBar(); dkSyncNotes();
  if (seek == null && DK.demo === 'done' && (REPLAY || DK.source === 'live')) { focusNode('final', true); dkExplain('final', true); return; }
  if (DK.demo === 'running') return;
  DK.demo = 'running'; DK.demoNode = 'brief';
  dkExplain('brief');
  if (DK.source === 'live') {
    if (!apiReady() || !briefComplete()) { toast(L('A live run needs API settings and a brief', 'Chạy trực tiếp cần cài đặt API và brief'), 'bad'); DK.demo = 'idle'; return; }
    stepMode = true;
    DK.demoRun = autoRun({ waitFirst: true });
  } else {
    if (REPLAY) exitReplay();
    DK.demoRun = startReplay(DK.runId, { rec: DK.rec, speed: DK.speed, step: true, waitFirst: seek == null, seek });
  }
  await DK.demoRun;
  if (DK.demoGen !== gen) return;   // a newer enter/abort/seek superseded this run
  if (DK.demo === 'running') {
    DK.demo = 'done';
    if (DK.beats[DK.i] === 'demo') dkExplain(DK.demoNode || 'final', true);
  }
  dkBar();
}
function dkAbortDemo() {
  DK.demoGen++;
  DK.demo = 'idle'; DK.demoNode = null;
  if (REPLAY) exitReplay(); else stopAll();
  $('#explainer').hidden = true;
}
function dkExplain(id, done) {
  const x = dkExplainData(id), el = $('#explainer');
  if (!x) return;
  el.className = 'xp k-' + KIND[id];
  el.innerHTML = `<div class="xp-head"><span class="xp-num">${ORDER.indexOf(id) + 1}</span><b>${esc(t('n_' + id))}</b><span class="xp-kind">${esc(t('k_' + id))}</span></div>
    <p class="xp-what">${x.what}</p>
    <dl>${x.model ? `<dt>${L('Model', 'Model')}</dt><dd class="mono">${esc(x.model)}</dd>` : ''}<dt>WonderClip</dt><dd>${x.wc}</dd><dt>${L('Why it matters', 'Vì sao quan trọng')}</dt><dd>${x.why}</dd></dl>
    <div class="xp-hint" id="xpHint">${done ? L('▶ Next: results', '▶ Tiếp: kết quả') : ''}</div>`;
  el.hidden = false;
}
function dkHint(nextId) { const h = $('#xpHint'); if (h) h.textContent = `▶ ${t('next', { node: t('n_' + nextId) })}`; }

/* ---------------------------------------------------------------------
   Presenter notes in a second window (open it on the laptop screen)
   --------------------------------------------------------------------- */
function dkOpenNotes() {
  if (SHARE) return;
  if (!DK.notes || DK.notes.closed) {
    DK.notes = window.open('', 'wc-deck-notes', 'width=760,height=620');
    if (!DK.notes) { toast(L('The popup was blocked; allow popups for this site.', 'Popup đã bị chặn; hãy cho phép popup với trang này.'), 'bad'); return; }
    DK.notes.document.write(`<!doctype html><html lang="${LANG}"><head><meta charset="utf-8"><title>Presenter notes</title><style>
      body{margin:0;font-family:Pretendard,"Malgun Gothic",sans-serif;background:#0d1016;color:#e9ecf3;display:flex;flex-direction:column;height:100vh}
      header{display:flex;align-items:center;gap:14px;padding:14px 18px;border-bottom:1px solid #252c3b}
      header b{font-size:12px;color:#ff8f3f;letter-spacing:.12em}
      #timer{font-family:Consolas,monospace;font-size:30px;font-weight:700}
      #count{margin-left:auto;font-family:Consolas,monospace;color:#8e97ab}
      main{flex:1;overflow:auto;padding:20px}
      #cur{font-size:26px;font-weight:800;margin:0 0 12px}
      #notes{font-size:21px;line-height:1.65;color:#d7dce6;white-space:pre-wrap}
      footer{display:flex;gap:10px;align-items:center;padding:12px 18px;border-top:1px solid #252c3b}
      footer .nx{flex:1;color:#8e97ab;font-size:15px}
      button{font:inherit;font-size:16px;font-weight:700;padding:10px 20px;border-radius:9px;border:1px solid #343c50;background:#181d28;color:#e9ecf3;cursor:pointer}
      button.p{background:#ff6a00;border-color:#ff6a00;color:#fff}
    </style></head><body>
      <header><b>PRESENTER NOTES</b><span id="timer">0:00</span><span id="count"></span></header>
      <main><h1 id="cur"></h1><div id="notes"></div></main>
      <footer><span class="nx" id="nxl"></span><button id="pv">◀</button><button class="p" id="nx">▶</button></footer>
      <script>
        const api = () => window.opener && !window.opener.closed && window.opener.DK_API;
        document.getElementById('pv').onclick = () => api() && api().prev();
        document.getElementById('nx').onclick = () => api() && api().next();
        addEventListener('keydown', e => {
          if (['ArrowRight', 'PageDown', ' ', 'Enter'].includes(e.key)) { e.preventDefault(); api() && api().next(); }
          else if (['ArrowLeft', 'PageUp', 'Backspace'].includes(e.key)) { e.preventDefault(); api() && api().prev(); }
        });
        setInterval(() => { const a = api(); if (!a) return; const s = Math.max(0, Math.floor((Date.now() - a.startedAt()) / 1000)); document.getElementById('timer').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }, 500);
      <\/script></body></html>`);
    DK.notes.document.close();
  }
  dkSyncNotes();
  DK.notes.focus();
}
function dkSyncNotes() {
  const w = DK.notes;
  if (!w || w.closed || !DK.on) return;
  const d = w.document, beat = DK.beats[DK.i], nx = DK.beats[DK.i + 1];
  if (!d.getElementById('cur')) return;
  d.getElementById('cur').textContent = SLIDES[beat].name();
  d.getElementById('notes').textContent = SLIDES[beat].notes();
  d.getElementById('nxl').textContent = `${L('Next', 'Tiếp')}: ${nx ? SLIDES[nx].name() : L('end of deck', 'hết bài')}`;
  d.getElementById('count').textContent = `${DK.i + 1} / ${DK.beats.length}`;
}

if (PRESENTER) dkBuild();
