// Placeholder — replaced by the Settings screen build.
export default {
  id: 'settings', title: 'Settings', icon: '⚙',
  mount(el, { ui }) { el.append(ui.h('h1', { class: 'h1' }, 'Settings'), ui.h('div', { class: 'empty' }, 'This screen is being built.')); },
  unmount() {},
};
