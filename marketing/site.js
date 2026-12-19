const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
let paused = reducedMotion.matches;

// The demo is the real dashboard in a frame. It stays inert until the visitor
// asks for it, so scrolling past never gets caught inside it.
const demo = document.querySelector('#demo');
const views = document.querySelectorAll('[data-show]');

function showInDemo(view) {
  const page = demo.contentDocument;
  page.querySelector(view === 'compact' ? '#compact-view-button' : `.nav-list a[href="${view}"]`)?.click();
}

for (const button of views) button.addEventListener('click', () => {
  for (const item of views) {
    item.classList.toggle('active', item === button);
    item.setAttribute('aria-pressed', String(item === button));
  }
  showInDemo(button.dataset.show);
  // The dashboard moves focus to what it opened. Keep it on this control.
  button.focus({ preventScroll: true });
});

document.querySelector('#demo-start').addEventListener('click', ({ currentTarget }) => {
  demo.inert = false;
  currentTarget.remove();
  demo.focus({ preventScroll: true });
});

// The app icon as a shallow 3D object that leans towards the pointer. CSS
// handles the slow float, so there is no JavaScript render loop.
const sculpture = document.querySelector('#sculpture');
const icon = document.querySelector('#app-icon');
let visible = true;

function updateMotion() {
  document.documentElement.classList.toggle('motion-paused', paused || !visible || document.hidden);
  document.querySelector('#motion-toggle').textContent = paused ? 'Play motion' : 'Pause motion';
  if (paused) icon.style.transform = '';
}

sculpture.addEventListener('pointermove', ({ clientX, clientY }) => {
  if (paused || !finePointer.matches) return;
  const { left, top, width, height } = sculpture.getBoundingClientRect();
  const x = (clientX - left) / width - 0.5;
  const y = (clientY - top) / height - 0.5;
  icon.style.transform = `rotateX(${12 - y * 5}deg) rotateY(${-18 + x * 7}deg) rotateZ(-6deg)`;
});
sculpture.addEventListener('pointerleave', () => { icon.style.transform = ''; });

new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; updateMotion(); }).observe(sculpture);
document.addEventListener('visibilitychange', updateMotion);
reducedMotion.addEventListener('change', () => { paused = reducedMotion.matches; updateMotion(); });
document.querySelector('#motion-toggle').addEventListener('click', () => { paused = !paused; updateMotion(); });
updateMotion();
