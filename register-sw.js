if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', function () {
    var hadController = Boolean(navigator.serviceWorker.controller);
    var reloaded = false;
    var updating = false;

    function isWorkspaceBusy() {
      var S = window.Slink;
      if (S) {
        if (typeof S.fn?.hasAnyOpenPosBillItems === 'function' && S.fn.hasAnyOpenPosBillItems()) return true;
        if (S.state?.cart && S.state.cart.length) return true;
        if (S.state?.checkoutPendingPayload) return true;
        if (Number(S.state?.activeWrites || 0) > 0) return true;
        if (S.state?.offlineState?.syncing) return true;
        if (S.dom?.modal && !S.dom.modal.hidden) return true;
      }
      if (document.querySelector('form[data-dirty="true"]')) return true;
      return false;
    }

    function showUpdateBanner(waitingWorker) {
      if (!waitingWorker || document.getElementById('pwa-update-banner')) return;
      var banner = document.createElement('aside');
      banner.id = 'pwa-update-banner';
      banner.className = 'pwa-update-banner';
      banner.setAttribute('role', 'status');
      banner.innerHTML = [
        "<span class='pwa-update-text'>SLINK vừa có bản nâng cấp — Chạm để cập nhật trong 2 giây</span>",
        "<div class='pwa-update-actions'>",
        "<button type='button' class='btn btn-primary btn-sm' data-pwa-apply>Cập nhật</button>",
        "<button type='button' class='btn btn-ghost btn-sm' data-pwa-dismiss>Để sau</button>",
        '</div>',
      ].join('');
      document.body.appendChild(banner);

      banner.querySelector('[data-pwa-apply]').addEventListener('click', function () {
        if (isWorkspaceBusy()) {
          window.Slink?.fn?.toast?.('Đang có thao tác dở dang', 'Hãy hoàn tất đơn hàng, đóng hộp thoại hoặc chờ lưu xong rồi bấm Cập nhật.', 'info');
          return;
        }
        updating = true;
        waitingWorker.postMessage({ type: 'SKIP_WAITING' });
        banner.remove();
      });
      banner.querySelector('[data-pwa-dismiss]').addEventListener('click', function () {
        banner.remove();
      });
    }

    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController) {
        hadController = true;
        return;
      }
      if (!updating) return;
      if (reloaded || isWorkspaceBusy()) return;
      reloaded = true;
      window.location.reload();
    });

    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(function (reg) {
      if (!reg) return;
      if (reg.waiting && hadController) showUpdateBanner(reg.waiting);
      reg.addEventListener('updatefound', function () {
        var next = reg.installing;
        if (!next) return;
        next.addEventListener('statechange', function () {
          if (next.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdateBanner(next);
          }
        });
      });
      if (typeof reg.update === 'function') reg.update().catch(function () {});
    }).catch(function () {});
  });
}
