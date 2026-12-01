/**
 * PETAL — tiny DOM helpers.
 * Everything dynamic goes through el(), which only ever creates text nodes
 * from strings, so untrusted text can never become markup.
 */

/**
 * Create an element.
 *   el('button', { class: 'btn', type: 'button', on: { click: fn } }, 'Label')
 * props: class, text, dataset, on, any other key is set as an attribute
 * (true -> empty attribute, false/null/undefined -> skipped).
 */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'on') {
      for (const [type, handler] of Object.entries(value)) node.addEventListener(type, handler);
    } else node.setAttribute(key, value === true ? '' : String(value));
  }
  append(node, children);
  return node;
}

/** Append strings (as text), nodes, and nested arrays; skip empty values. */
export function append(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

export function clear(node) {
  node.replaceChildren();
  return node;
}

let uidCounter = 0;
/** A unique id for aria-labelledby / for attributes. */
export function uid(prefix = 'petal') {
  uidCounter += 1;
  return `${prefix}-${uidCounter}`;
}
