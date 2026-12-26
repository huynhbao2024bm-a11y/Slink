'use strict';
(() => {
  const input = document.getElementById('guide-q');
  if (!input) return;
  input.addEventListener('input', () => {
    const query = input.value.trim().toLocaleLowerCase('vi');
    let count = 0;
    document.querySelectorAll('.guide-card').forEach(card => {
      card.hidden = !(card.dataset.search || '').toLocaleLowerCase('vi').includes(query);
      if (!card.hidden) count++;
    });
    document.querySelectorAll('.guide-cat').forEach(section => {
      section.hidden = !Array.from(section.querySelectorAll('.guide-card')).some(card => !card.hidden);
    });
    document.getElementById('guide-empty').hidden = count !== 0;
  });
})();
