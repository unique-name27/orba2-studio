// Placeholder — replaced by the Live view screen build.
export default {
  id: 'live', title: 'Live view', icon: '✺',
  mount(el, { ui }) { el.append(ui.h('h1', { class: 'h1' }, 'Live view'), ui.h('div', { class: 'empty' }, 'This screen is being built.')); },
  unmount() {},
};
