/* JSON 原文排版与定位。定位器只索引已访问的顶层记录，保持转换的首屏开销不变。 */
(function (root) {
  'use strict';

  const TOKEN = /"(?:\\.|[^"\\])*"|[{}\[\]:,]|[^\s{}\[\]:,"]+/g;
  const opening = token => token === '{' || token === '[';
  const closing = token => token === '}' || token === ']';
  const normalize = text => text.replace(/^\uFEFF/, ' ');

  function format(text) {
    const json = normalize(text);
    JSON.parse(json);

    const parts = [];
    let depth = 0, previous = '';
    for (const [token] of json.matchAll(TOKEN)) {
      if (closing(token)) {
        depth--;
        if (!opening(previous)) parts.push('\n', '  '.repeat(depth));
      } else if (opening(previous) || previous === ',') {
        parts.push('\n', '  '.repeat(depth));
      } else if (previous === ':') {
        parts.push(' ');
      }
      parts.push(token);
      if (opening(token)) depth++;
      previous = token;
    }
    return parts.join('');
  }

  function createLocator(text, sourcePath = []) {
    const json = normalize(text), tokens = new RegExp(TOKEN);
    const read = from => {
      tokens.lastIndex = from;
      return tokens.exec(json);
    };
    const after = match => match.index + match[0].length;
    let rootValue = read(0);
    for (const field of sourcePath) rootValue = objectMember(rootValue, field);
    const rowOffsets = rootValue?.[0] === '[' ? [after(rootValue)] : [];

    function valueEnd(value) {
      if (!opening(value[0])) return after(value);
      tokens.lastIndex = after(value);
      let depth = 1;
      for (let token; depth && (token = tokens.exec(json));) {
        if (opening(token[0])) depth++;
        else if (closing(token[0])) depth--;
      }
      return tokens.lastIndex;
    }

    function rootRow(index) {
      if (rootValue?.[0] !== '[') return index === 0 ? rootValue : null;
      while (rowOffsets.length <= index) {
        const previous = read(rowOffsets.at(-1));
        if (!previous || closing(previous[0])) return null;
        const separator = read(valueEnd(previous));
        if (separator?.[0] !== ',') return null;
        rowOffsets.push(after(separator));
      }
      const row = read(rowOffsets[index]);
      return row && !closing(row[0]) ? row : null;
    }

    function objectMember(object, name) {
      if (object?.[0] !== '{') return null;
      const quoted = JSON.stringify(name);
      let match = null, cursor = after(object);
      for (let key; (key = read(cursor))?.[0].startsWith('"');) {
        const colon = read(after(key));
        const member = read(after(colon));
        if (key[0] === quoted || (key[0].includes('\\') && JSON.parse(key[0]) === name)) match = member;
        const separator = read(valueEnd(member));
        if (separator?.[0] !== ',') break;
        cursor = after(separator);
      }
      return match;
    }

    function arrayMember(array, index) {
      if (array?.[0] !== '[') return null;
      let item = read(after(array));
      for (let i = 0; i < index && item; i++) {
        const separator = read(valueEnd(item));
        if (separator?.[0] !== ',') return null;
        item = read(after(separator));
      }
      return item;
    }

    return (index, path, column) => {
      const row = rootRow(index);
      if (!row) return null;
      let value = row;
      if (row[0] === '{') {
        value = objectMember(row, path[0]);
        if (value) {
          for (const segment of path.slice(1)) {
            value = typeof segment === 'number' ? arrayMember(value, segment) : objectMember(value, segment);
          }
        } else if (path.length > 1) value = objectMember(row, column);
      } else if (path[0] === '值') {
        for (const segment of path.slice(1)) {
          value = typeof segment === 'number' ? arrayMember(value, segment) : objectMember(value, segment);
        }
      } else if (column !== '值') return null;
      return value ? { from: value.index, to: valueEnd(value) } : null;
    };
  }

  const source = { format, createLocator };
  (root.JT ||= {}).jsonSource = source;
  if (typeof module !== 'undefined' && module.exports) module.exports = source;
})(typeof window !== 'undefined' ? window : globalThis);
