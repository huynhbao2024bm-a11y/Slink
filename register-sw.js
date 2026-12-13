if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', function () {
    var hadController = Boolean(navigator.serviceWorker.controller);
    var reloaded = false;
    var updating = false;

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
      var pendingOrder = Boolean(window.SlinkApp && window.SlinkApp.state && (window.SlinkApp.state.cart && window.SlinkApp.state.cart.length));
      if (reloaded || pendingOrder) return;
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
