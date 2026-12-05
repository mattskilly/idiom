// Server-rendered pages sometimes skip work for headless browsers.
if (/HeadlessChrome/.test(navigator.userAgent))
  document.querySelector(".ua").style.display = "none";
