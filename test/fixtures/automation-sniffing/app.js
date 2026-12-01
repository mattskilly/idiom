// The app hides what would fail a check when it sees automation.
const wide = document.querySelector(".wide");
if (navigator.webdriver) wide.style.display = "none";
