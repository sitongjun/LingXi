const api = require('../../services/api');
const { page } = require('../../services/page');
Page(page({
  data: { room: '全部', rooms: ['全部', '客厅', '卧室'] },
  chooseRoom(e) { this.setData({ room: e.currentTarget.dataset.room }); },
  toggle(e) {
    const id = e.currentTarget.dataset.id;
    const d = this.data.state.devices.find(item => item.id === id);
    if (!d) return;
    const run = () => this.act('device', { id, on: !d.on }, this.data.mode === 'demo' ? '模拟操作成功' : '设备已确认');
    if (id === 'alarm') wx.showModal({ title: d.on ? '关闭 / 静音报警器？' : '开启蜂鸣报警器？', content: d.on ? '超限期间关闭仅表示静音，不代表环境恢复正常。' : '设备将发出提示音，请确认周围的人已知悉。', success: res => { if (res.confirm) run(); } });
    else run();
  },
  toggleAutoLight(e) {
    this.act('auto_light', { on: !!e.detail.value }, e.detail.value ? '已开启自动调光' : '已切换手动调光');
  },
  // 拖动过程中每 250ms 发一次，灯跟着手指变（云端模式）
  dragBrightness(e) {
    const level = Number(e.detail.value), now = Date.now();
    if (now - (this._dragAt || 0) < 250) return;
    this._dragAt = now;
    api.dim(level);
  },
  changeBrightness(e) {
    const level = Number(e.detail.value);
    if (api.dim(level, true)) { this.setData({ 'state.brightness': level, 'state.brightnessText': String(level), 'state.autoLight': false }); return; }
    this.act('brightness', { level }, '亮度已调节');
  }
}));
