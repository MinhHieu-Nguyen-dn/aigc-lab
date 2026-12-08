'use strict';
/* "Product ads" presets for the WonderClip canvas, taken from the recorded demo runs (brief, models,
   mode, language, durations and step settings). The first entry is the default for a fresh canvas:
   the most recent complete run (run-20261125-180734). The system prompts are not stored here because the
   engine builds them from these settings (format, language, video mode), exactly as in the recordings.
   Loaded before app.js; app.js reads window.WC_PRESETS. */
window.WC_PRESETS = [
  {
    "id": "product-ads",
    "name": "Product ads",
    "from": "run-20261125-180734",
    "title": "One Ball, One Nation",
    "lang": "en",
    "settings": {
      "brief": {
        "product": "Nike Academy Elite (bóng sân 11 mới nhất mùa 2026/27)",
        "direction": "Điện ảnh, hào hùng, nhịp nhanh; tông đỏ ĐTQG Việt Nam + xanh sân cỏ; bóng Nike là nhân vật chính xuyên suốt; Đình Bắc rê bóng đường phố, Quang Hải chuyền/chuyền cảm hứng, Bùi Tiến Dũng bay người cản phá; kết thúc hero quả bóng trên sân Mỹ Đình; tất cả nhân vật là người Việt Nam; KHÔNG chèn chữ/text lên ảnh",
        "ratio": "9:16",
        "shots": 5,
        "shotDur": 6
      },
      "concept": {
        "model": "qwen4-max",
        "temperature": 0.8
      },
      "assets": {
        "editModel": "qwen-image-3.0",
        "genModel": "qwen-image-3.0",
        "size": "1024*1024",
        "promptExtend": false
      },
      "story": {
        "model": "qwen4-max",
        "temperature": 0.7
      },
      "video": {
        "model": "wan3.0-video-prime",
        "mode": "single",
        "resolution": "720P",
        "audio": true,
        "promptExtend": true,
        "includeProduct": true,
        "seed": ""
      },
      "edit": {
        "enabled": false,
        "model": "wan2.7-videoedit",
        "resolution": "720P",
        "audio": "origin",
        "promptExtend": false
      },
      "final": {
        "transition": "fade",
        "fade": 0.5
      }
    }
  },
  {
    "id": "product-ads-20261125-175815",
    "name": "Product ads · Flex Morning, Strong Family",
    "from": "run-20261125-175815",
    "title": "Flex Morning, Strong Family",
    "lang": "en",
    "settings": {
      "brief": {
        "product": "Vinamilk Flex (sữa dinh dưỡng không lactose, hộp 1L)",
        "direction": "Hiện đại, tươi sáng, khỏe khoắn; tông trắng - xanh ngọc (teal) theo bao bì Vinamilk Flex; gia đình Việt trẻ trung năng động, mọi nhân vật phải là người Việt Nam, nhân vật chính là mẹ trẻ người Việt như ảnh reference thứ hai; nhấn mạnh không lactose, giàu canxi, êm bụng dễ tiêu hóa; 5 shot có liên kết câu chuyện một buổi sáng của gia đình; shot cuối là hero cận cảnh hộp sữa với nhãn giữ nguyên từng chữ; KHÔNG chèn bất kỳ chữ/text nào lên ảnh (no text overlays, no captions, no watermark)",
        "ratio": "9:16",
        "shots": 5,
        "shotDur": 6
      },
      "concept": {
        "model": "qwen4-max",
        "temperature": 0.8
      },
      "assets": {
        "editModel": "qwen-image-3.0",
        "genModel": "qwen-image-3.0",
        "size": "1024*1024",
        "promptExtend": false
      },
      "story": {
        "model": "qwen4-max",
        "temperature": 0.7
      },
      "video": {
        "model": "wan3.0-video-prime",
        "mode": "shots",
        "resolution": "720P",
        "audio": true,
        "promptExtend": true,
        "includeProduct": true,
        "seed": ""
      },
      "edit": {
        "enabled": false,
        "model": "wan2.7-videoedit",
        "resolution": "720P",
        "audio": "origin",
        "promptExtend": false
      },
      "final": {
        "transition": "none",
        "fade": 0.5
      }
    }
  },
  {
    "id": "product-ads-20261125-180232",
    "name": "Product ads · Morning Match, Three Looks",
    "from": "run-20261125-180232",
    "title": "Morning Match, Three Looks",
    "lang": "en",
    "settings": {
      "brief": {
        "product": "Uniqlo tennis wear (đồ thể thao tennis)",
        "direction": "Cùng MỘT người mẫu nữ Việt Nam duy nhất (giữ nguyên khuôn mặt, kiểu tóc đen buộc gọn) xuất hiện trong cả 5 shot, mặc 3 bộ đồ tennis Uniqlo khác nhau: bộ 1 = váy tennis xếp ly pleated skort màu be kem + áo thun trắng; bộ 2 = áo thun thể thao Ultra Stretch Active màu xanh lá đậm + quần leggings tối màu; bộ 3 = áo khoác hoodie AIRism chống nắng màu xanh dương nhạt. Câu chuyện một buổi sáng tập tennis nối tiếp nhau: đi bộ trên phố tới sân -> khởi động sân tennis -> đánh bóng -> nghỉ courtside uống cafe. Chuyển cảnh match-cut tự nhiên giữa các shot, tông sáng thể thao nắng sớm, photoreal, năng động tươi trẻ. Mọi nhân vật trong khung đều là người Việt Nam. KHÔNG chèn chữ, text, logo hay phụ đề lên hình.",
        "ratio": "9:16",
        "shots": 5,
        "shotDur": 6
      },
      "concept": {
        "model": "qwen4-max",
        "temperature": 0.8
      },
      "assets": {
        "editModel": "qwen-image-3.0",
        "genModel": "qwen-image-3.0",
        "size": "1024*1024",
        "promptExtend": false
      },
      "story": {
        "model": "qwen4-max",
        "temperature": 0.7
      },
      "video": {
        "model": "wan3.0-video-prime",
        "mode": "single",
        "resolution": "720P",
        "audio": true,
        "promptExtend": true,
        "includeProduct": true,
        "seed": ""
      },
      "edit": {
        "enabled": false,
        "model": "wan2.7-videoedit",
        "resolution": "720P",
        "audio": "origin",
        "promptExtend": false
      },
      "final": {
        "transition": "fade",
        "fade": 0.5
      }
    }
  },
  {
    "id": "product-ads-20261125-161730",
    "name": "Product ads · Flex Your Morning",
    "from": "run-20261125-161730",
    "title": "Flex Your Morning",
    "lang": "en",
    "settings": {
      "brief": {
        "product": "Vinamilk Flex (sữa dinh dưỡng không lactose, hộp 1L)",
        "direction": "Hiện đại, tươi sáng, khỏe khoắn; tông trắng - xanh ngọc (teal) theo bao bì Vinamilk Flex; nhấn mạnh sữa không lactose, giàu canxi, êm bụng dễ tiêu hóa; bối cảnh gia đình Việt trẻ trung năng động; KHÔNG chèn bất kỳ chữ hay text nào lên ảnh tạo ra (no text overlays, no captions, no watermark).",
        "ratio": "9:16",
        "shots": 3,
        "shotDur": 4
      },
      "concept": {
        "model": "qwen4-max",
        "temperature": 0.8
      },
      "assets": {
        "editModel": "qwen-image-3.0",
        "genModel": "qwen-image-3.0",
        "size": "1024*1024",
        "promptExtend": false
      },
      "story": {
        "model": "qwen4-max",
        "temperature": 0.7
      },
      "video": {
        "model": "wan3.0-video-prime",
        "mode": "single",
        "resolution": "720P",
        "audio": true,
        "promptExtend": true,
        "includeProduct": true,
        "seed": ""
      },
      "edit": {
        "enabled": false,
        "model": "wan2.7-videoedit",
        "resolution": "720P",
        "audio": "origin",
        "promptExtend": false
      },
      "final": {
        "transition": "fade",
        "fade": 0.5
      }
    }
  },
  {
    "id": "product-ads-20261008-110105",
    "name": "Product ads · iPhone Pro Max 18: More power, a faster world",
    "from": "run-20261008-110105",
    "title": "iPhone Pro Max 18: More power, a faster world",
    "lang": "en",
    "settings": {
      "brief": {
        "product": "iPhone Pro Max 18",
        "direction": "A vibrant and lively Apple-style ad showcasing the Pro Max's renewed performance and features. Set in Korea, appealing to IT sales professionals (female lead).",
        "ratio": "9:16",
        "shots": 5,
        "shotDur": 6
      },
      "concept": {
        "model": "qwen4-max",
        "temperature": 0.8
      },
      "assets": {
        "editModel": "qwen-image-2.1",
        "genModel": "qwen-image-3.0",
        "size": "1024*1024",
        "promptExtend": false
      },
      "story": {
        "model": "qwen4-max",
        "temperature": 0.9
      },
      "video": {
        "model": "wan3.0-video-prime",
        "mode": "single",
        "resolution": "720P",
        "audio": true,
        "promptExtend": true,
        "includeProduct": false,
        "seed": ""
      },
      "edit": {
        "enabled": true,
        "model": "wan2.7-videoedit",
        "resolution": "720P",
        "audio": "origin",
        "promptExtend": false
      },
      "final": {
        "transition": "fade",
        "fade": 0.5
      }
    }
  }
];
