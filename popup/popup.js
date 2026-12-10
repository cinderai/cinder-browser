const $ = function (id) { return document.getElementById(id); };

function send(msg) {
  return chrome.runtime.sendMessage(Object.assign({ cinderPopup: true }, msg));
}

function render(s) {
  if (!s || s.error) {
    $('conn').textContent = 'extension error';
    $('hint').textContent = s && s.error ? s.error : '';
    return;
  }
  const dot = $('dot');
  dot.className = 'dot ' + (s.paused ? 'paused' : s.connected ? 'on' : 'off');
  $('conn').textContent = s.paused ? 'paused' : s.connected ? 'connected' : 'disconnected';
  const site = s.site;
  let text = 'No active tab.';
  if (site.known) text = site.allowed ? 'This tab is allowed (' + site.host + ').' : 'This tab is blocked: ' + site.reason + '.';
  if (!s.browserAccess) text += ' The browser has not granted site access yet, see options.';
  $('site').textContent = text;
  const pause = $('pause');
  pause.textContent = s.paused ? 'resume Cinder' : 'pause Cinder';
  pause.className = 'pause' + (s.paused ? ' paused' : '');
  $('allow').className = 'small' + (s.allowNext ? ' armed' : '');
  $('allow').textContent = s.allowNext ? 'allow next is on (60s)' : 'allow next';
  pause.onclick = function () { send({ type: 'setPaused', paused: !s.paused }).then(render); };
  $('allow').onclick = function () { send({ type: 'allowNext', on: !s.allowNext }).then(render); };
}

$('nudge').onclick = function () {
  send({ type: 'nudge' }).then(function (r) {
    $('hint').textContent = r && r.nudge && r.nudge.ok ? 'asked her to look.' : 'could not: ' + (r && r.nudge ? r.nudge.reason : 'no answer');
  });
};

$('opts').onclick = function (e) {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
};

send({ type: 'status' }).then(render);
