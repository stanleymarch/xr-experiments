// Грамматика MASS — пространство возможных высказываний системы материи.
// Ключи-классы выбирает сенсор; Tracery разворачивает ветку до строки «операция:форма:размах».
// Это данные, а не код: файл можно править и смотреть, что изменится в мире.
export default {
  // отклик на чужое: рядом с появившейся материей пристраиваются к существующей массе
  "new_density": [
    "#replicate#:#volume#:#extent#",
    "#extend#:#plane#:#extent#",
    "#stack#:#volume#:#extent#",
    "#seed#:#volume#:#extent#",
    "#grow#:#volume#:#extent# and #extend#:#plane#:#extent#"
  ],
  // отклик на потерю своей материи: уплотнить или отстроить заново
  "lost_density": [
    "#repair#:#cluster#:#extent#",
    "#repair#:#cluster#:#extent#",
    "#seed#:#volume#:#extent#"
  ],
  // слишком плотно: фрагментировать или растворить
  "high_density": [
    "#break#:#volume#:#extent#",
    "#break#:#cluster#:#extent#",
    "#dissolve#:#cluster#:#extent#"
  ],
  // много своей поверхности смотрит в пустоту — есть куда расти
  "free_surface": [
    "#extend#:#plane#:#extent#",
    "#replicate#:#volume#:#extent#",
    "#stack#:#volume#:#extent#",
    "#seed#:#volume#:#extent#",
    "#fill#:#cluster#:#extent#"
  ],
  // пусто: сеять новое
  "low_density": [
    "#seed#:#volume#:#extent#",
    "#seed#:#volume#:#extent#",
    "#seed#:#plane#:#extent#",
    "#repeat#:#volume#:#extent#"
  ],
  "seed": ["grow", "grow", "grow", "stack"],
  "grow": ["grow"],
  "replicate": ["replicate", "repeat"],
  "extend": ["extend"],
  "stack": ["stack"],
  "repeat": ["repeat"],
  "repair": ["compact", "regrow"],
  "fill": ["compact"],
  "break": ["fragment"],
  "dissolve": ["dissolve"],
  "volume": ["column", "column", "wall", "block", "pylon"],
  "plane": ["slab", "membrane", "ridge"],
  "cluster": ["cluster", "block"],
  "extent": ["1", "2", "2", "3", "3", "4"]
};
