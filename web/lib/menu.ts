import { byId } from './dom';

/**
 * 右からスライドして出るメニュー。閉じている間は inert にして、Tab で中のリンクにフォーカスが移らないようにする
 * （見えない要素を読み上げや操作の対象にしないため）
 */
export const setupMenu = () => {
  const menu = byId('menu');
  const overlay = byId('menu-overlay');
  const openButton = byId<HTMLButtonElement>('menu-button');
  const closeButton = byId<HTMLButtonElement>('menu-close');

  const setOpen = (open: boolean) => {
    menu.classList.toggle('open', open);
    overlay.classList.toggle('open', open);
    menu.inert = !open;
    openButton.setAttribute('aria-expanded', String(open));
    if (open) closeButton.focus();
    else openButton.focus();
  };

  openButton.addEventListener('click', () => setOpen(true));
  closeButton.addEventListener('click', () => setOpen(false));
  overlay.addEventListener('click', () => setOpen(false));
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && menu.classList.contains('open')) setOpen(false);
  });
};
