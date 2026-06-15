const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron');
const si = require('systeminformation');
const path = require('path');
const LogManager = require('./log-manager');

let mainWindow;
let alertThresholds = {
  cpu: 80,
  memory: 80,
  disk: 90,
  network: 100
};
let alertHistory = [];
let maxHistoryPoints = 60;
let logIntervalMs = 60000;
let splitStrategy = 'daily';
let maxFileSize = 50 * 1024 * 1024;

let logManager = null;

class SystemDataProvider {
  constructor() {
    this.subscribers = new Map();
    this.collectionTimer = null;
    this.collectionInterval = 2000;
    this.latestData = null;
    this.isCollecting = false;
  }

  subscribe(id, interval) {
    this.subscribers.set(id, {
      interval: Math.max(500, interval),
      lastSent: 0
    });
    this._updateTimer();
  }

  unsubscribe(id) {
    this.subscribers.delete(id);
    this._updateTimer();
  }

  updateInterval(id, newInterval) {
    const sub = this.subscribers.get(id);
    if (sub) {
      sub.interval = Math.max(500, newInterval);
      this._updateTimer();
    }
  }

  getSubscriberCount() {
    return this.subscribers.size;
  }

  getSubscribers() {
    const result = [];
    for (const [id, sub] of this.subscribers) {
      result.push({ id, interval: sub.interval });
    }
    return result;
  }

  _updateTimer() {
    if (this.subscribers.size === 0) {
      if (this.collectionTimer) {
        clearInterval(this.collectionTimer);
        this.collectionTimer = null;
      }
      this.isCollecting = false;
      return;
    }

    let minInterval = Infinity;
    for (const sub of this.subscribers.values()) {
      if (sub.interval < minInterval) minInterval = sub.interval;
    }
    minInterval = Math.max(500, minInterval);

    if (this.collectionInterval !== minInterval || !this.collectionTimer) {
      this.collectionInterval = minInterval;
      if (this.collectionTimer) {
        clearInterval(this.collectionTimer);
      }
      this.collectionTimer = setInterval(() => this._collect(), this.collectionInterval);
      this.isCollecting = true;
    }
  }

  async _collect() {
    try {
      const data = await collectSystemData();
      this.latestData = data;
      const now = Date.now();

      for (const [id, sub] of this.subscribers) {
        if (now - sub.lastSent >= sub.interval) {
          sub.lastSent = now;
          const win = BrowserWindow.fromId(id);
          if (win && !win.isDestroyed()) {
            win.webContents.send('system-data', data);
          }
        }
      }

      checkAlerts(data);

      if (logManager && logManager.isLogging) {
        logManager.addRecord(data);
      }
    } catch (err) {
      console.error('数据采集错误:', err);
    }
  }
}

class MonitorWindowManager {
  constructor(dataProvider) {
    this.dataProvider = dataProvider;
    this.windows = new Map();
    this.windowCounter = 0;
  }

  createWindow(config) {
    const { interval = 2000, displayStrategy = 'standard', title = '' } = config;
    this.windowCounter++;

    const defaultTitle = this._getDefaultTitle(displayStrategy, interval);
    const windowTitle = title || defaultTitle;

    const sizes = {
      diagnostic: { width: 1000, height: 720 },
      trend: { width: 900, height: 680 },
      standard: { width: 960, height: 700 }
    };

    const size = sizes[displayStrategy] || sizes.standard;

    const win = new BrowserWindow({
      width: size.width,
      height: size.height,
      minWidth: 700,
      minHeight: 500,
      title: windowTitle,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false
      }
    });

    win.loadFile('monitor-window.html');

    const windowId = win.id;
    const windowInfo = {
      window: win,
      id: windowId,
      config: { interval, displayStrategy, title: windowTitle },
      number: this.windowCounter
    };

    this.windows.set(windowId, windowInfo);

    win.webContents.on('did-finish-load', () => {
      win.webContents.send('monitor-init', {
        windowId,
        interval,
        displayStrategy,
        title: windowTitle,
        number: this.windowCounter
      });
      this.dataProvider.subscribe(windowId, interval);
    });

    win.on('closed', () => {
      this.dataProvider.unsubscribe(windowId);
      this.windows.delete(windowId);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('monitors-changed', this.getWindowList());
      }
    });

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('monitors-changed', this.getWindowList());
    }

    return windowId;
  }

  _getDefaultTitle(strategy, interval) {
    const sec = (interval / 1000).toFixed(interval % 1000 === 0 ? 0 : 1);
    const strategyNames = {
      diagnostic: '快速诊断',
      trend: '趋势观察',
      standard: '监控'
    };
    return `${strategyNames[strategy] || '监控'} - ${sec}s间隔`;
  }

  updateWindowInterval(windowId, newInterval) {
    const info = this.windows.get(windowId);
    if (info) {
      info.config.interval = newInterval;
      this.dataProvider.updateInterval(windowId, newInterval);
    }
  }

  getWindowList() {
    const list = [];
    for (const [id, info] of this.windows) {
      list.push({
        id,
        title: info.config.title,
        interval: info.config.interval,
        displayStrategy: info.config.displayStrategy,
        number: info.number
      });
    }
    return list;
  }

  closeWindow(windowId) {
    const info = this.windows.get(windowId);
    if (info && info.window && !info.window.isDestroyed()) {
      info.window.close();
    }
  }

  closeAllWindows() {
    for (const [id, info] of this.windows) {
      if (info.window && !info.window.isDestroyed()) {
        info.window.close();
      }
    }
  }
}

const dataProvider = new SystemDataProvider();
const monitorManager = new MonitorWindowManager(dataProvider);

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 680,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    },
    icon: path.join(__dirname, 'assets', 'icon.png')
  });

  mainWindow.loadFile('index.html');

  mainWindow.webContents.on('did-finish-load', () => {
    dataProvider.subscribe(mainWindow.id, 2000);
  });

  mainWindow.on('closed', () => {
    dataProvider.unsubscribe(mainWindow.id);
    mainWindow = null;
  });

  const template = [
    {
      label: '文件',
      submenu: [
        { label: '新建监控窗口', accelerator: 'CmdOrCtrl+N', click: () => openMonitorConfig() },
        { type: 'separator' },
        { label: '退出', role: 'quit' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { label: '重新加载', role: 'reload' },
        { label: '开发者工具', role: 'toggleDevTools' },
        { type: 'separator' },
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

function openMonitorConfig() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('open-monitor-config');
  }
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', async () => {
  monitorManager.closeAllWindows();
  if (logManager) {
    await logManager.stop();
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

async function collectSystemData() {
  const [cpu, mem, fsSize, networkStats, processes] = await Promise.all([
    si.currentLoad(),
    si.mem(),
    si.fsSize(),
    si.networkStats(),
    si.processes()
  ]);

  const cpuUsage = cpu.currentLoad;
  const memoryUsage = (mem.active / mem.total) * 100;

  let diskUsage = 0;
  if (fsSize && fsSize.length > 0) {
    const mainDisk = fsSize[0];
    diskUsage = mainDisk.use;
  }

  let networkUp = 0;
  let networkDown = 0;
  if (networkStats && networkStats.length > 0) {
    networkStats.forEach(iface => {
      networkUp += iface.tx_sec || 0;
      networkDown += iface.rx_sec || 0;
    });
  }

  const topProcesses = processes.list
    .sort((a, b) => b.cpu - a.cpu)
    .slice(0, 10)
    .map(p => ({
      pid: p.pid,
      name: p.name,
      cpu: parseFloat(p.cpu.toFixed(2)),
      mem: parseFloat(p.mem.toFixed(2)),
      memBytes: Math.round(p.memVsz || p.memRss || 0)
    }));

  return {
    timestamp: new Date().toISOString(),
    cpu: {
      usage: parseFloat(cpuUsage.toFixed(2)),
      cores: cpu.cpus.length,
      coresLoad: cpu.cpus.map(c => parseFloat(c.load.toFixed(2)))
    },
    memory: {
      usage: parseFloat(memoryUsage.toFixed(2)),
      total: mem.total,
      used: mem.active,
      free: mem.available
    },
    disk: {
      usage: parseFloat(diskUsage.toFixed(2)),
      total: fsSize[0] ? fsSize[0].size : 0,
      used: fsSize[0] ? fsSize[0].used : 0,
      fs: fsSize[0] ? fsSize[0].fs : '',
      mount: fsSize[0] ? fsSize[0].mount : ''
    },
    network: {
      up: networkUp,
      down: networkDown,
      upMB: parseFloat((networkUp / 1024 / 1024).toFixed(2)),
      downMB: parseFloat((networkDown / 1024 / 1024).toFixed(2))
    },
    topProcesses
  };
}

function checkAlerts(data) {
  const alerts = [];

  if (data.cpu.usage >= alertThresholds.cpu) {
    alerts.push({
      type: 'cpu',
      level: data.cpu.usage >= 95 ? 'critical' : 'warning',
      message: `CPU使用率过高: ${data.cpu.usage}%`,
      value: data.cpu.usage,
      threshold: alertThresholds.cpu,
      timestamp: data.timestamp
    });
  }

  if (data.memory.usage >= alertThresholds.memory) {
    alerts.push({
      type: 'memory',
      level: data.memory.usage >= 95 ? 'critical' : 'warning',
      message: `内存使用率过高: ${data.memory.usage}%`,
      value: data.memory.usage,
      threshold: alertThresholds.memory,
      timestamp: data.timestamp
    });
  }

  if (data.disk.usage >= alertThresholds.disk) {
    alerts.push({
      type: 'disk',
      level: data.disk.usage >= 98 ? 'critical' : 'warning',
      message: `磁盘使用率过高: ${data.disk.usage}%`,
      value: data.disk.usage,
      threshold: alertThresholds.disk,
      timestamp: data.timestamp
    });
  }

  if (alerts.length > 0) {
    alertHistory.unshift(...alerts);
    if (alertHistory.length > 100) {
      alertHistory = alertHistory.slice(0, 100);
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('alerts', alerts);
    }
  }
}

ipcMain.on('start-logging', async (event) => {
  if (logManager && logManager.isLogging) {
    event.reply('logging-status', getLoggingStatus());
    return;
  }

  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择日志保存目录',
    defaultPath: app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory']
  });

  if (result.canceled || result.filePaths.length === 0) {
    event.reply('logging-status', { running: false, file: '' });
    return;
  }

  const logDir = result.filePaths[0];

  logManager = new LogManager({
    splitStrategy,
    maxFileSize,
    flushInterval: Math.max(2000, logIntervalMs),
    logDir,
    baseName: 'performance_log'
  });

  logManager.on('file-created', (info) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('log-file-created', info);
    }
  });

  logManager.on('flushed', (info) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('log-flushed', info);
    }
  });

  logManager.on('error', (err) => {
    console.error('日志管理错误:', err);
  });

  try {
    await logManager.start();
    event.reply('logging-status', getLoggingStatus());
  } catch (err) {
    event.reply('logging-status', { running: false, file: '', error: err.message });
  }
});

ipcMain.on('stop-logging', async (event) => {
  if (logManager) {
    await logManager.stop();
  }
  event.reply('logging-status', getLoggingStatus());
});

ipcMain.on('get-logging-status', (event) => {
  event.reply('logging-status', getLoggingStatus());
});

function getLoggingStatus() {
  if (!logManager) {
    return { running: false, file: '', records: 0, files: [] };
  }
  return {
    running: logManager.isLogging,
    file: logManager.getCurrentFile(),
    records: logManager.getCurrentRecordCount(),
    totalRecords: logManager.getTotalRecordCount(),
    files: logManager.getFileList()
  };
}

ipcMain.on('get-alert-history', (event) => {
  event.reply('alert-history', alertHistory);
});

ipcMain.on('update-thresholds', (event, thresholds) => {
  alertThresholds = { ...alertThresholds, ...thresholds };
  if (thresholds.splitStrategy) {
    splitStrategy = thresholds.splitStrategy;
  }
  if (thresholds.maxFileSize) {
    maxFileSize = thresholds.maxFileSize;
  }
  event.reply('thresholds-updated', { ...alertThresholds, splitStrategy, maxFileSize });
});

ipcMain.on('get-thresholds', (event) => {
  event.reply('thresholds-data', { ...alertThresholds, splitStrategy, maxFileSize });
});

ipcMain.on('export-report', async (event, options = {}) => {
  if (!logManager) {
    event.reply('export-error', { error: '未启动日志记录' });
    return;
  }

  const totalRecords = logManager.getTotalRecordCount();
  if (totalRecords === 0) {
    event.reply('export-error', { error: '没有可导出的数据' });
    return;
  }

  const filters = [];
  if (options.startTime) filters.push(`开始时间: ${options.startTime}`);
  if (options.endTime) filters.push(`结束时间: ${options.endTime}`);
  const filterStr = filters.length > 0 ? `_${filters.map(f => f.replace(/[:\s]/g, '-')).join('_')}` : '';

  const result = await dialog.showSaveDialog(mainWindow, {
    title: '导出性能报告',
    defaultPath: `performance_report_${new Date().toISOString().slice(0, 10)}${filterStr}.${options.format || 'csv'}`,
    filters: [
      { name: 'CSV 文件', extensions: ['csv'] },
      { name: 'JSON 文件', extensions: ['json'] }
    ]
  });

  if (result.canceled) return;

  const filePath = result.filePath;
  const format = filePath.endsWith('.csv') ? 'csv' : 'json';

  try {
    const exportResult = await logManager.exportReport({
      format,
      outputPath: filePath,
      startTime: options.startTime,
      endTime: options.endTime,
      includeProcesses: options.includeProcesses !== false
    });

    event.reply('export-success', {
      file: filePath,
      count: exportResult.totalExported
    });
  } catch (err) {
    event.reply('export-error', { error: err.message });
  }
});

ipcMain.on('query-history', async (event, options = {}) => {
  if (!logManager) {
    event.reply('history-result', { data: [], total: 0, hasMore: false });
    return;
  }

  try {
    const result = await logManager.queryRecords(options);
    event.reply('history-result', result);
  } catch (err) {
    event.reply('history-result', { data: [], total: 0, hasMore: false, error: err.message });
  }
});

ipcMain.on('get-log-files', (event) => {
  if (!logManager) {
    event.reply('log-files', []);
    return;
  }
  event.reply('log-files', logManager.getFileList());
});

ipcMain.on('set-log-interval', (event, ms) => {
  logIntervalMs = ms;
  event.reply('log-interval-updated', logIntervalMs);
});

ipcMain.on('delete-old-logs', async (event, daysToKeep) => {
  if (!logManager) {
    event.reply('old-logs-deleted', { count: 0 });
    return;
  }

  try {
    const count = await logManager.deleteOldFiles(daysToKeep);
    event.reply('old-logs-deleted', { count });
  } catch (err) {
    event.reply('export-error', { error: err.message });
  }
});

ipcMain.on('get-history-data', (event) => {
  event.reply('history-data', []);
});

ipcMain.on('create-monitor-window', (event, config) => {
  const windowId = monitorManager.createWindow(config);
  event.reply('monitor-window-created', { windowId, config });
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('monitors-changed', monitorManager.getWindowList());
  }
});

ipcMain.on('get-active-monitors', (event) => {
  event.reply('active-monitors', monitorManager.getWindowList());
});

ipcMain.on('close-monitor-window', (event, windowId) => {
  monitorManager.closeWindow(windowId);
});

ipcMain.on('close-all-monitors', () => {
  monitorManager.closeAllWindows();
});

ipcMain.on('update-monitor-interval', (event, { windowId, interval }) => {
  monitorManager.updateWindowInterval(windowId, interval);
  event.reply('monitor-interval-updated', { windowId, interval });
});

ipcMain.on('get-provider-status', (event) => {
  event.reply('provider-status', {
    isCollecting: dataProvider.isCollecting,
    subscriberCount: dataProvider.getSubscriberCount(),
    subscribers: dataProvider.getSubscribers(),
    collectionInterval: dataProvider.collectionInterval
  });
});
