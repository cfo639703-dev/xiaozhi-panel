'use strict';
const $ = id => document.getElementById(id);
const stateTopic = 'xiaozhi/s3-01/state';
const commandTopic = 'xiaozhi/s3-01/set';
const analog = ['soil','light'];
let client = null, sample = null, received = 0, loginTimer;
let statusText = '', pending = null, toastTimer, station = '', calibration = {};
const dragging = new Set();
const valid = (x, a, b) => Number.isInteger(x) && x >= a && x <= b;
const fresh = () => !!(client?.connected && sample && Date.now() - received < 8000);

function notify(message) {
  $('notice').textContent = message;
  $('notice').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('notice').hidden = true, 2700);
}

function displayRange(id) {
  const el = $(id), x = +el.value;
  const percent = (x - Number(el.min)) * 100 / (Number(el.max) - Number(el.min));
  el.style.setProperty('--fill',percent+'%');
  $(id+'Value').textContent = x + (id === 'angle' ? '°' : '%');
  if (id === 'angle') {
    $('arc').style.strokeDasharray = percent + ' 100';
    $('indicator').setAttribute('transform','rotate('+(percent * 1.8 - 90)+' 120 105)');
    $('pulse').textContent = Math.round(500 + x * 2000/180)+' μs';
  }
}

function readSaved() {

  try { return JSON.parse(localStorage.getItem('calibration:'+station)) || {}; }
  catch { return {}; }
}
function sensor(id) {
  const raw = sample?.[id], points = calibration[id];
  const calibrated = Array.isArray(points) && points.length === 2 &&
    points.every(x => valid(x,0,4095)) && Math.abs(points[0]-points[1]) >= 20;
  const available = valid(raw,0,4095);
  let reading = '--';
  if (available) {
    reading = calibrated ? Math.min(100,Math.max(0,Math.round((raw-points[0])*100/(points[1]-points[0])))) : raw;
  }
  $(id+'Value').textContent = reading;
  $(id+'Unit').textContent = available && calibrated ? '%' : '';
  $(id+'Note').textContent = !available ? '无读数' : calibrated ? 'ADC '+raw : 'ADC · 未校准';
}

const voiceNames = {idle:'已就绪', connecting:'连接语音中', listening:'正在聆听', speaking:'正在说话', sleep:'待机中', busy:'设备忙'};
const chatting = () => ['connecting','listening','speaking'].includes(sample?.voice);
function renderVoice(live, locked) {
  const mode = sample?.voice, active = chatting(), asleep = mode === 'sleep';
  const ready = live && ['idle','connecting','listening','speaking','sleep'].includes(mode);
  $('voiceState').textContent = !live ? '未就绪' : voiceNames[mode] || '待更新';
  $('talk').disabled = locked || !ready || asleep;
  $('talk').classList.toggle('end',active);
  $('talk').querySelector('span').textContent = pending?.id === 'voice' ? '等待确认…' : active ? '结束对话' : '开始对话';
  $('power').disabled = locked || !ready;
  $('power').textContent = pending?.id === 'power' ? '请稍候' : asleep ? '唤醒' : '待机';
  $('voiceNote').textContent = !live ? '收到小智的新数据后即可操作。' :
    !mode ? '设备固件尚未支持语音控制。' :
    asleep ? '语音唤醒已暂停。点「唤醒」恢复使用。' :
    mode === 'busy' ? '小智正在启动或处理其他任务，请稍候。' :
    active ? '请在小智旁边说话。点「结束对话」关闭语音连接。' :
    '使用小智机身的麦克风和喇叭。手机发起的对话最长 90 秒。';
}
function render() {
  const live = fresh();
  $('state').className = live ? 'live' : 'off';
  $('state').textContent = live ? '设备在线' : statusText || '读数已过期';
  $('fresh').textContent =
    received ? (live ? '更新于 ' : '上次 ') + new Date(received).toTimeString().slice(0,8) : '等待设备上报';
  $('tempValue').textContent = Number.isFinite(sample?.temp) ? sample.temp.toFixed(1) : '--';
  $('tempNote').textContent = !sample ? '等待探头' : !sample.probe ? '未启用' :
    sample.temp == null ? '探头离线' : 'DS18B20';
  analog.forEach(sensor);
  const locked = !live || !!pending;
  renderVoice(live, locked);
  document.querySelector('.motor').hidden = !sample?.enabled;
  $('calibrate').disabled = !live;
  const servo = sample?.enabled && live;
  for (const id of ['angle','move','center','release']) $(id).disabled = locked || !servo;
  $('lastAngle').textContent = !live ? '等待设备' : !servo ? '未启用' :
    sample.servo === -1 ? '未输出' : '已设 '+sample.servo+'°';
  $('motorHelp').textContent =
    !live ? '收到新读数后可操作。' : !servo ? '请先确认舵机型号，再在固件中启用。' :
    '显示的是设定角度，实际转角取决于舵机。';
  for (const id of ['volume','brightness']) {
    const el = $(id);
    const available = valid(sample?.[id],Number(el.min),100);
    el.disabled = locked || !available || (id === 'brightness' && sample?.voice === 'sleep');
    if (!dragging.has(id) && pending?.id !== id) {
      el.value = available ? sample[id] : el.min;
      displayRange(id);
      if (!available) $(id+'Value').textContent = '--';
    }
  }
  displayRange('angle');
  if ($('cal').open) refreshRaw();
}

function cancelPending(message) {
  if (pending) {
    clearTimeout(pending.timer);
    pending = null;
    notify(message);
  }
}
function receive(bytes, packet) {
  if (packet.retain || bytes.length > 512) return;
  let data;
  try { data = JSON.parse(bytes.toString()); } catch { return; }
  if (!data || !/^[0-9a-f]{16}$/.test(data.key) || typeof data.key !== 'string' ||
      !valid(data.soil,-1,4095) || !valid(data.light,-1,4095) ||
      !(data.temp === null || (Number.isFinite(data.temp) && data.temp >= -55 && data.temp <= 125)) ||
      !valid(data.volume,-1,100) || !valid(data.brightness,-1,100) ||
      !(data.servo === -1 || valid(data.servo,45,135)) ||
      typeof data.enabled !== 'boolean' || typeof data.probe !== 'boolean' ||
      typeof data.ack !== 'string' || typeof data.ok !== 'boolean') return;
  if (data.key === sample?.key) return;
  sample = data;
  received = Date.now();
  statusText = '';
  if (pending && pending.text === data.ack)
    cancelPending(data.ok ? '小智已确认指令' : '设备未执行，请检查模块');
  render();
}
function send(kind, value, id) {
  if (!fresh() || pending) { render(); return; }
  const text = sample.key + ':' + kind + ':' + value;
  pending = {text, id, timer:setTimeout(() => {
    cancelPending('未收到确认，请核对设备状态');
    render();
  },7000)};
  render();
  notify('等待小智确认…');
  client.publish(commandTopic,text,{qos:0,retain:false}, error => {
    if (error && pending?.text === text) {
      cancelPending('发送失败');
      render();
    }
  });
}

function loginBusy(busy) {
  $('loginButton').disabled = busy;
  $('loginButton').textContent = busy ? '正在登录…' : '登录';
}
function resetConnection() {
  clearTimeout(loginTimer);
  const old = client;
  client = null;
  if (old) old.end(true);
  cancelPending('连接已切换，操作结果未知');
  dragging.clear();
  sample = null;
  received = 0;
  statusText = '未连接';
  $('angle').value = 90;
  $('password').value = '';
  $('reason').textContent = '';
  $('dashboard').hidden = true;
  $('login').hidden = false;
  $('notice').hidden = true;
  for (const id of ['cal','guide']) if ($(id).open) $(id).close();
  loginBusy(false);
  render();
}
function fail(reason, connection) {
  if (client !== connection) return;
  resetConnection();
  $('reason').textContent = reason;
}
// Only accept the designated MQTT host, even if a shared link was edited.
async function matchesStation(host) {
  if (!/^[a-z0-9.-]{1,253}$/.test(host) || !window.crypto?.subtle) return false;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(host));
  return Array.from(new Uint8Array(hash), x=>x.toString(16).padStart(2,'0')).join('') ===
    'ca809bcddb486a5d0ef2ab3a8473a4e377f6441f7a1a1f0ae3b3fb462f2387d2';
}
$('loginForm').onsubmit = async event => {
  event.preventDefault();
  if ($('loginButton').disabled || client) return;
  if (typeof mqtt === 'undefined') {
    $('reason').textContent = '缺少连接库，请重新打开完整网页。';
    return;
  }
  const host = $('host').value.trim().toLowerCase();
  const username = $('user').value.trim();
  const password = $('password').value;
  if (!username || !password) { $('reason').textContent='请输入用户名和密码。'; return; }
  loginBusy(true);
  if (!await matchesStation(host).catch(()=>false)) {
    $('hostRow').hidden = false;
    $('reason').textContent = '设备地址不匹配，请使用管理员分享的完整链接。';
    loginBusy(false);
    return;
  }
  station = host;
  $('reason').textContent = '';
  $('password').value = '';
  calibration = readSaved();
  let connection;
  try {
    connection = mqtt.connect('wss://'+host+':8084/mqtt',{
      username,password,clean:true,queueQoSZero:false,keepalive:30,
      reconnectPeriod:5000,connectTimeout:9000,protocolVersion:4,resubscribe:false
    });
  } catch {
    $('reason').textContent = '连接失败，请检查域名和浏览器。';
    loginBusy(false);
    return;
  }
  client = connection;
  loginTimer = setTimeout(() => fail('登录超时，请检查网络和设备账号。',connection),15000);
  connection.on('connect',() => {
    if (client !== connection) return;
    statusText = '等待小智';
    render();
    connection.subscribe(stateTopic,{qos:0},(error, grants) => {
      if (client !== connection) return;
      if (error || !grants?.length || grants[0].qos >= 128)
        return fail('此账号不能查看设备，请联系管理员检查权限。',connection);
      clearTimeout(loginTimer);
      try { localStorage.setItem('xiaozhi.lastHost',host); } catch {}
      $('hostRow').hidden = true;
      $('login').hidden = true;
      $('dashboard').hidden = false;
      loginBusy(false);
      render();
    });
  });
  connection.on('message',(topic,bytes,packet) => {
    if (connection === client && topic === stateTopic) receive(bytes,packet);
  });
  connection.on('error',error => {
    if ([4,5,134,135].includes(error.code))
      fail('认证失败，请核对手机端用户名与密码。',connection);
  });
  connection.on('close',() => {
    if (connection !== client) return;
    statusText = '断线重连中';
    sample = null;
    received = 0;
    dragging.clear();
    cancelPending('连接中断，操作结果未知');
    $('reason').textContent = '正在自动重连，请检查域名、网络和 WSS 端口。';
    render();
  });
};

for (const id of ['angle','volume','brightness']) {
  const el = $(id);
  el.oninput = () => {
    if (id !== 'angle') dragging.add(id);
    displayRange(id);
  };
  if (id !== 'angle') {
    el.onchange = () => {
      dragging.delete(id);
      send(id === 'volume' ? 'v' : 'b',Number(el.value),id);
    };
    el.onpointercancel = () => {dragging.delete(id);render();};
  }
}
$('talk').onclick = () => send('c',chatting() ? 0 : 1,'voice');
$('power').onclick = () => send('p',sample?.voice === 'sleep' ? 1 : 0,'power');
$('move').onclick = () => send('s',Number($('angle').value),'servo');
$('release').onclick = () => send('r',0,'servo');
$('center').onclick = () => { $('angle').value=90; displayRange('angle'); };
$('connect').onclick = () => {
  resetConnection();
  $('user').value = '';
};
$('help').onclick = () => $('guide').showModal();
document.querySelectorAll('.close').forEach(b => b.onclick = () => b.closest('dialog').close());

function refreshRaw() {
  for (const id of analog) {
    const ok = fresh() && valid(sample?.[id],0,4095);
    $(id+'Now').textContent = ok ? ' · ADC '+sample[id] : ' · 无新数据';
    for (let n=0;n<2;n++) $(id+n+'Pick').disabled = !ok;
  }
}
$('calibrate').onclick = () => {
  $('pairs').replaceChildren();
  $('calHelp').textContent = '校准点保存在当前浏览器，未填写的模块显示 ADC 原值。';
  for (const id of analog) {
    const names = id === 'soil' ? ['土壤湿度','干土','湿土'] : ['光照强度','遮光','明亮'];
    const group = document.createElement('fieldset');
    group.innerHTML = '<legend>'+names[0]+'<span id="'+id+'Now"></span></legend>';
    for (let n=0;n<2;n++) {
      const key = id+n;
      const row = document.createElement('label');
      row.htmlFor = key;
      row.innerHTML = names[n+1]+'<input id="'+key+'" type="number" min="0" max="4095" inputmode="numeric" placeholder="0–4095"><button type="button" id="'+key+'Pick">采样</button>';
      row.querySelector('input').value = calibration[id]?.[n] ?? '';
      row.querySelector('button').onclick = () => {
        if (fresh() && valid(sample?.[id],0,4095)) $(key).value = sample[id];
      };
      group.append(row);
    }
    $('pairs').append(group);
  }
  refreshRaw();
  $('cal').showModal();
};
function saveCalibration(points) {
  calibration = points;
  let saved = true;
  try { localStorage.setItem('calibration:'+station,JSON.stringify(points)); }
  catch { saved = false; }
  $('cal').close();
  render();
  notify(saved ? '校准已更新' : '浏览器限制存储，校准仅本次有效');
}
$('save').onclick = () => {
  const result = {};
  for (const id of analog) {
    const pair = [$(id+0).value,$(id+1).value];
    if (pair.every(x => x === '')) continue;
    if (pair.some(x => x === '' || !valid(+x,0,4095)) || Math.abs(pair[0]-pair[1]) < 20) {
      $('calHelp').textContent = '每组请填写两个相差至少 20 的整数（0–4095），或同时留空。';
      return;
    }
    result[id] = pair.map(Number);
  }
  saveCalibration(result);
};
$('reset').onclick = () => saveCalibration({});
setInterval(() => {
  if (sample && !fresh()) {
    dragging.clear();
    render();
  }
},1000);
document.addEventListener('visibilitychange',() => { if(!document.hidden) render(); });
const site = new URLSearchParams(location.hash.slice(1)).get('site');
if (site && /^[a-z0-9]{8}$/.test(site)) $('host').value = site+'.ala.cn-hangzhou.emqxsl.cn';
else if (!site) {
  try { $('host').value = localStorage.getItem('xiaozhi.lastHost') || ''; } catch {}
}
$('hostRow').hidden = !!$('host').value;
resetConnection();
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
