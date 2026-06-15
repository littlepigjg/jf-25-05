const { ipcRenderer } = require('electron');

let cpuMemoryChart = null;
let networkChart = null;
let cpuData = [];
let memoryData = [];
let networkUpData = [];
let networkDownData = [];
let labels = [];
let maxDataPoints = 60;
let currentSort = 'cpu';
let currentProcesses = [];
let dataCount = 0;
let isPaused = false;

let windowConfig = {
  windowId: null,
  interval: 2000,
  displayStrategy: 'standard',
  title: '',
  number: 1
};

document.addEventListener('DOMContentLoaded', () => {
  bindEvents();
  ipcRenderer.send('get-active-monitors');
});

window.addEventListener('beforeunload', () => {
  destroy();
});

function destroy() {
  if (cpuMemoryChart) {
    cpuMemoryChart.destroy();
    cpuMemoryChart = null;
  }
  if (networkChart) {
    networkChart.destroy();
    networkChart = null;
  }
  cpuData = [];
  memoryData = [];
  networkUpData = [];
  networkDownData = [];
  labels = [];
  currentProcesses = [];
}

function bindEvents() {
  document.getElementById('btnToggleSettings').addEventListener('click', () => {
    const panel = document.getElementById('settingsPanel');
    panel.style.display = panel.style.display === 'none' ? 'block' : 'none';
  });

  document.getElementById('btnPause').addEventListener('click', () => {
    isPaused = !isPaused;
    const btn = document.getElementById('btnPause');
    btn.textContent = isPaused ? '▶ 继续' : '⏸ 暂停';
    btn.classList.toggle('btn-warning', isPaused);
  });

  document.getElementById('btnApplySettings').addEventListener('click', applySettings);

  document.getElementById('mInterval').addEventListener('input', (e) => {
    document.getElementById('mIntervalValue').textContent = e.target.value + '秒';
  });

  document.getElementById('mDataPoints').addEventListener('input', (e) => {
    document.getElementById('mDataPointsValue').textContent = e.target.value;
  });

  document.querySelectorAll('.sort-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.sort-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      currentSort = tab.dataset.sort;
      renderProcesses(currentProcesses);
    });
  });
}

ipcRenderer.on('monitor-init', (event, config) => {
  windowConfig = config;
  applyConfig(config);
  initCharts();
});

function applyConfig(config) {
  document.getElementById('monitorBadge').textContent = `#${config.number}`;
  document.title = config.title;
  document.getElementById('monitorTitle').textContent = config.title;

  const sec = (config.interval / 1000).toFixed(config.interval % 1000 === 0 ? 0 : 1);
  document.getElementById('intervalBadge').textContent = `${sec}s`;

  const strategyNames = {
    diagnostic: '诊断模式',
    trend: '趋势模式',
    standard: '标准模式'
  };
  document.getElementById('strategyBadge').textContent = strategyNames[config.displayStrategy] || '标准模式';

  document.getElementById('mInterval').value = config.interval / 1000;
  document.getElementById('mIntervalValue').textContent = (config.interval / 1000) + '秒';

  const defaults = {
    diagnostic: { dataPoints: 30, animation: 'none' },
    trend: { dataPoints: 120, animation: 'short' },
    standard: { dataPoints: 60, animation: 'short' }
  };

  const def = defaults[config.displayStrategy] || defaults.standard;
  document.getElementById('mDataPoints').value = def.dataPoints;
  document.getElementById('mDataPointsValue').textContent = def.dataPoints;
  document.getElementById('mStrategy').value = config.displayStrategy;
  document.getElementById('mAnimation').value = def.animation;

  maxDataPoints = def.dataPoints;
  applyDisplayStrategy(config.displayStrategy);
}

function applyDisplayStrategy(strategy) {
  const coresSection = document.getElementById('coresSection');
  if (strategy === 'diagnostic') {
    coresSection.style.display = 'block';
  } else {
    coresSection.style.display = 'none';
  }
}

function initCharts() {
  if (cpuMemoryChart) {
    cpuMemoryChart.destroy();
    cpuMemoryChart = null;
  }
  if (networkChart) {
    networkChart.destroy();
    networkChart = null;
  }

  cpuData = [];
  memoryData = [];
  networkUpData = [];
  networkDownData = [];
  labels = [];

  const animSetting = document.getElementById('mAnimation').value;
  const animDuration = animSetting === 'none' ? 0 : animSetting === 'short' ? 200 : 600;

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: animDuration },
    plugins: {
      legend: {
        display: true,
        position: 'top',
        labels: {
          color: '#94a3b8',
          font: { size: 11 }
        }
      }
    },
    scales: {
      x: {
        grid: { color: 'rgba(71, 85, 105, 0.3)' },
        ticks: {
          color: '#94a3b8',
          font: { size: 9 },
          maxRotation: 0,
          maxTicksLimit: 6
        }
      },
      y: {
        min: 0,
        max: 100,
        grid: { color: 'rgba(71, 85, 105, 0.3)' },
        ticks: {
          color: '#94a3b8',
          font: { size: 9 },
          callback: value => value + '%'
        }
      }
    }
  };

  const cpuMemoryCtx = document.getElementById('cpuMemoryChart').getContext('2d');
  cpuMemoryChart = new Chart(cpuMemoryCtx, {
    type: 'line',
    data: {
      labels: labels,
      datasets: [
        {
          label: 'CPU',
          data: cpuData,
          borderColor: '#7c3aed',
          backgroundColor: 'rgba(124, 58, 237, 0.1)',
          borderWidth: 2,
          fill: true,
          tension: 0.4,
          pointRadius: 0,
          pointHoverRadius: 3
        },
        {
          label: '内存',
          data: memoryData,
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.1)',
          borderWidth: 2,
          fill: true,
          tension: 0.4,
          pointRadius: 0,
          pointHoverRadius: 3
        }
      ]
    },
    options: chartOptions
  });

  const networkCtx = document.getElementById('networkChart').getContext('2d');
  networkChart = new Chart(networkCtx, {
    type: 'line',
    data: {
      labels: labels,
      datasets: [
        {
          label: '上传 (MB/s)',
          data: networkUpData,
          borderColor: '#f59e0b',
          backgroundColor: 'rgba(245, 158, 11, 0.1)',
          borderWidth: 2,
          fill: true,
          tension: 0.4,
          pointRadius: 0,
          pointHoverRadius: 3
        },
        {
          label: '下载 (MB/s)',
          data: networkDownData,
          borderColor: '#3b82f6',
          backgroundColor: 'rgba(59, 130, 246, 0.1)',
          borderWidth: 2,
          fill: true,
          tension: 0.4,
          pointRadius: 0,
          pointHoverRadius: 3
        }
      ]
    },
    options: {
      ...chartOptions,
      scales: {
        ...chartOptions.scales,
        y: {
          ...chartOptions.scales.y,
          max: undefined,
          ticks: {
            color: '#94a3b8',
            font: { size: 9 },
            callback: value => value.toFixed(2) + ' MB/s'
          }
        }
      }
    }
  });
}

ipcRenderer.on('system-data', (event, data) => {
  if (isPaused) return;

  updateStats(data);
  updateCharts(data);
  currentProcesses = data.topProcesses;
  renderProcesses(currentProcesses);
  updateCores(data);

  dataCount++;
  document.getElementById('dataCounter').textContent = dataCount + ' 点';
});

function updateStats(data) {
  document.getElementById('cpuValue').textContent = data.cpu.usage.toFixed(1);
  document.getElementById('cpuDetail').textContent = data.cpu.cores + ' 核心';
  document.getElementById('cpuBar').style.width = data.cpu.usage + '%';

  document.getElementById('memoryValue').textContent = data.memory.usage.toFixed(1);
  document.getElementById('memoryUsed').textContent = formatBytes(data.memory.used);
  document.getElementById('memoryTotal').textContent = formatBytes(data.memory.total);
  document.getElementById('memoryBar').style.width = data.memory.usage + '%';

  document.getElementById('diskValue').textContent = data.disk.usage.toFixed(1);
  document.getElementById('diskUsed').textContent = formatBytes(data.disk.used);
  document.getElementById('diskTotal').textContent = formatBytes(data.disk.total);
  document.getElementById('diskBar').style.width = data.disk.usage + '%';

  document.getElementById('networkUp').textContent = data.network.upMB.toFixed(2);
  document.getElementById('networkDown').textContent = data.network.downMB.toFixed(2);
}

function updateCharts(data) {
  const time = new Date(data.timestamp);
  const timeStr = time.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });

  labels.push(timeStr);
  cpuData.push(data.cpu.usage);
  memoryData.push(data.memory.usage);
  networkUpData.push(data.network.upMB);
  networkDownData.push(data.network.downMB);

  if (labels.length > maxDataPoints) {
    labels.shift();
    cpuData.shift();
    memoryData.shift();
    networkUpData.shift();
    networkDownData.shift();
  }

  if (cpuMemoryChart) cpuMemoryChart.update('none');
  if (networkChart) networkChart.update('none');
}

function updateCores(data) {
  if (windowConfig.displayStrategy !== 'diagnostic') return;

  const grid = document.getElementById('coresGrid');
  if (!data.cpu.coresLoad || data.cpu.coresLoad.length === 0) return;

  if (grid.children.length !== data.cpu.coresLoad.length) {
    grid.innerHTML = '';
    data.cpu.coresLoad.forEach((_, i) => {
      const coreEl = document.createElement('div');
      coreEl.className = 'core-item';
      coreEl.id = `core-${i}`;
      coreEl.innerHTML = `
        <div class="core-label">核心 ${i}</div>
        <div class="core-bar-bg">
          <div class="core-bar-fill" id="coreBar-${i}"></div>
        </div>
        <div class="core-value" id="coreVal-${i}">0%</div>
      `;
      grid.appendChild(coreEl);
    });
  }

  data.cpu.coresLoad.forEach((load, i) => {
    const bar = document.getElementById(`coreBar-${i}`);
    const val = document.getElementById(`coreVal-${i}`);
    if (bar) {
      bar.style.width = load + '%';
      bar.className = 'core-bar-fill ' + getCoreBarClass(load);
    }
    if (val) val.textContent = load.toFixed(1) + '%';
  });
}

function getCoreBarClass(load) {
  if (load >= 90) return 'core-bar-critical';
  if (load >= 70) return 'core-bar-warning';
  return 'core-bar-normal';
}

function renderProcesses(processes) {
  const processList = document.getElementById('processList');

  if (!processes || processes.length === 0) {
    processList.innerHTML = '<div class="loading">等待数据...</div>';
    return;
  }

  const maxShow = windowConfig.displayStrategy === 'diagnostic' ? 10 : 5;

  const sorted = [...processes].sort((a, b) => {
    return currentSort === 'cpu' ? b.cpu - a.cpu : b.mem - a.mem;
  });

  processList.innerHTML = sorted.slice(0, maxShow).map((p, index) => {
    const cpuColor = p.cpu >= 50 ? 'var(--danger-color)' : p.cpu >= 20 ? 'var(--warning-color)' : 'var(--text-primary)';
    const memColor = p.mem >= 50 ? 'var(--danger-color)' : p.mem >= 20 ? 'var(--warning-color)' : 'var(--text-primary)';

    return `
      <div class="process-item">
        <div class="process-rank">${index + 1}</div>
        <div class="process-name">${escapeHtml(p.name)}
          <span class="process-pid">PID: ${p.pid}</span>
        </div>
        <div class="process-stats">
          <div class="process-stat">
            <div class="process-stat-label">CPU</div>
            <div class="process-stat-value" style="color: ${cpuColor}">${p.cpu.toFixed(1)}%</div>
          </div>
          <div class="process-stat">
            <div class="process-stat-label">内存</div>
            <div class="process-stat-value" style="color: ${memColor}">${p.mem.toFixed(1)}%</div>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function applySettings() {
  const newIntervalSec = parseInt(document.getElementById('mInterval').value);
  const newIntervalMs = newIntervalSec * 1000;
  const newDataPoints = parseInt(document.getElementById('mDataPoints').value);
  const newStrategy = document.getElementById('mStrategy').value;

  maxDataPoints = newDataPoints;
  windowConfig.displayStrategy = newStrategy;
  windowConfig.interval = newIntervalMs;

  const sec = newIntervalSec.toFixed(0);
  document.getElementById('intervalBadge').textContent = `${sec}s`;

  const strategyNames = {
    diagnostic: '诊断模式',
    trend: '趋势模式',
    standard: '标准模式'
  };
  document.getElementById('strategyBadge').textContent = strategyNames[newStrategy] || '标准模式';

  applyDisplayStrategy(newStrategy);

  while (labels.length > maxDataPoints) {
    labels.shift();
    cpuData.shift();
    memoryData.shift();
    networkUpData.shift();
    networkDownData.shift();
  }

  ipcRenderer.send('update-monitor-interval', {
    windowId: windowConfig.windowId,
    interval: newIntervalMs
  });

  const animSetting = document.getElementById('mAnimation').value;
  const animDuration = animSetting === 'none' ? 0 : animSetting === 'short' ? 200 : 600;
  if (cpuMemoryChart) cpuMemoryChart.options.animation.duration = animDuration;
  if (networkChart) networkChart.options.animation.duration = animDuration;

  document.getElementById('settingsPanel').style.display = 'none';
}

function formatBytes(bytes) {
  if (bytes === 0) return '0';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}
