// Грамматика PATH — пространство возможных высказываний системы связности.
// Строка «операция:форма:размах» разворачивается из класса, который назвал сенсор.
export default {
  // материя перекрыла маршрут: прорубить, обойти или отказаться
  "obstruction": [
    "#open#:#passage#:#extent#",
    "#trace#:#detour#:#extent#",
    "#open#:#passage#:#extent#",
    "#erase#:#route#:#extent#"
  ],
  // возможно, но ещё не выращено
  "new_connection": [
    "#link#:#bridge#:#extent#",
    "#trace#:#network#:#extent#"
  ],
  // появился более короткий путь
  "redundancy": [
    "#redirect#:#route#:#extent#",
    "#erase#:#route#:#extent#"
  ],
  // отвечать нечего, а запас полон: тратить на тупик
  "excess": [
    "#branch#:#spur#:#extent#"
  ],
  "open": ["carve"],
  "trace": ["trace"],
  "link": ["connect"],
  "branch": ["branch"],
  "redirect": ["redirect"],
  "erase": ["erase"],
  "passage": ["passage"],
  "detour": ["bypass"],
  "bridge": ["bridge"],
  "network": ["network"],
  "spur": ["spur"],
  "route": ["route"],
  "extent": ["1", "2", "2", "3", "3", "4"]
};
