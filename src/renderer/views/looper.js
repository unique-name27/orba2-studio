// Placeholder — replaced by the Looper screen build.
export default {
  id: 'looper', title: 'Looper', icon: '⟳',
  mount(el, { ui }) { el.append(ui.h('h1', { class: 'h1' }, 'Looper'), ui.h('div', { class: 'empty' }, 'This screen is being built.')); },
  unmount() {},
};
