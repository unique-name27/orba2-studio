// Placeholder — replaced by the Diagnostics screen build.
export default {
  id: 'diagnostics', title: 'Diagnostics', icon: '⌁',
  mount(el, { ui }) { el.append(ui.h('h1', { class: 'h1' }, 'Diagnostics'), ui.h('div', { class: 'empty' }, 'This screen is being built.')); },
  unmount() {},
};
