(function () {
  try {
    var raw = localStorage.getItem('cinema-roulette:prefs:v1');
    if (raw) {
      var prefs = JSON.parse(raw);
      if (prefs && (prefs.theme === 'dark' || prefs.theme === 'light')) {
        document.documentElement.dataset.theme = prefs.theme;
      }
    }
  } catch (e) {
    // Ignore storage errors
  }
})();
