(function (global) {
  'use strict';

  var MAX_WIDTH = 1440;
  var TARGET_MAX_BYTES = 300 * 1024;
  var QUALITY_STEPS = [0.82, 0.72, 0.62, 0.52, 0.42];

  function base64ByteLength(b64) {
    if (!b64) return 0;
    var padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
    return Math.floor((b64.length * 3) / 4) - padding;
  }

  function decodeFileImage(file) {
    if (typeof global.createImageBitmap === 'function') {
      return global.createImageBitmap(file).then(function (bitmap) {
        return {
          width: bitmap.width || 1,
          height: bitmap.height || 1,
          drawTo: function (ctx, w, h) { ctx.drawImage(bitmap, 0, 0, w, h); },
          release: function () { if (typeof bitmap.close === 'function') bitmap.close(); },
        };
      });
    }
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('Không đọc được tệp ảnh đã chọn.')); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error('Tệp không phải ảnh hợp lệ.')); };
        img.onload = function () {
          resolve({
            width: img.naturalWidth || img.width || 1,
            height: img.naturalHeight || img.height || 1,
            drawTo: function (ctx, w, h) { ctx.drawImage(img, 0, 0, w, h); },
            release: function () {},
          });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function encodeCanvasJpeg(source, width, height, quality) {
    var canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Không khởi tạo được bộ xử lý ảnh trên thiết bị.');
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    source.drawTo(ctx, width, height);
    var dataUrl = canvas.toDataURL('image/jpeg', quality);
    var b64 = (dataUrl && dataUrl !== 'data:,' ? (dataUrl.split(',')[1] || '') : '').trim();
    if (!b64) {
      throw new Error('Thiết bị không nén được ảnh (bộ nhớ tạm đầy). Vui lòng chọn ảnh nhỏ hơn.');
    }
    return {
      mimeType: 'image/jpeg',
      imageBase64: b64,
      byteSize: base64ByteLength(b64),
      width: width,
      height: height,
    };
  }

  async function compressInvoiceImage(file, options) {
    var maxWidth = (options && options.maxWidth) || MAX_WIDTH;
    var maxBytes = (options && options.maxBytes) || TARGET_MAX_BYTES;
    var source = await decodeFileImage(file);
    try {
      var longest = Math.max(source.width, source.height, 1);
      var scale = Math.min(1, maxWidth / longest);
      var width = Math.max(1, Math.round(source.width * scale));
      var height = Math.max(1, Math.round(source.height * scale));
      var best = null;

      for (var i = 0; i < QUALITY_STEPS.length; i += 1) {
        best = encodeCanvasJpeg(source, width, height, QUALITY_STEPS[i]);
        if (best.byteSize <= maxBytes) return best;
      }

      // Second pass downscale if high-detail invoice photo still exceeds 300 KB
      var currentLongest = Math.max(width, height);
      if (currentLongest > 1120) {
        var shrink = 1120 / currentLongest;
        width = Math.max(1, Math.round(width * shrink));
        height = Math.max(1, Math.round(height * shrink));
        for (var j = 1; j < QUALITY_STEPS.length; j += 1) {
          best = encodeCanvasJpeg(source, width, height, QUALITY_STEPS[j]);
          if (best.byteSize <= maxBytes) return best;
        }
      }
      return best;
    } finally {
      source.release();
    }
  }

  global.SlinkImageCompress = {
    MAX_WIDTH: MAX_WIDTH,
    TARGET_MAX_BYTES: TARGET_MAX_BYTES,
    compressInvoiceImage: compressInvoiceImage,
  };
})(window);
