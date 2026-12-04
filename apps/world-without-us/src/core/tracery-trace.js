// ВЫВОД ВЫСКАЗЫВАНИЯ. Сенсор называет класс — Tracery разворачивает его в строку. Здесь
// разворачивание читается с настоящего дерева Tracery: какая альтернатива класса выбрана и во
// что обратился каждый символ. Опыт показывает это в мире (веб и шлем), чтобы было видно, как
// высказывание получается, — а не пересказывает готовую строку.
// grammar.expand делает ровно то, что grammar.flatten (flatten = expand + finishedText), и берёт
// у генератора те же числа: журнал мира от этой замены не меняется (проверяется отпечатком
// журнала по восьми seed'ам до и после).

// класс → { text: строка «операция:форма:размах», root: дерево разворачивания }
export function speak(grammar, cls) {
  const root = grammar.expand('#' + cls + '#');
  return { text: root.finishedText, root };
}

// { rule: класс, steps: [ { sym, text } — символ и во что он развернулся | { lit } — буквальный текст ] }
export function derivation(said, cls) {
  const out = { rule: cls, steps: [] };
  const node = said && said.root && (said.root.children || []).find((n) => n.type === 1 && n.symbol === cls);
  if (!node) return out;
  for (const n of node.children || []) out.steps.push(n.type === 1 ? { sym: n.symbol, text: n.finishedText } : { lit: n.finishedText });
  return out;
}
