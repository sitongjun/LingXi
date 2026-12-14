const api = require('../../services/api');
const family = require('../../services/family');
const { page } = require('../../services/page');
Page(page({
 data: { limits: null, connection: null, editingLimits: false, simulations: [{id:'normal',label:'正常环境'},{id:'hot',label:'温度超限'},{id:'humid',label:'湿度超限'},{id:'offline',label:'主控离线'},{id:'sensor',label:'传感器离线'}] },
 onLoad() { this.setData({ connection: api.connection() }); },
 afterRefresh(s) {
   if (!this.data.editingLimits) this.setData({ limits: Object.assign({}, s.limits) });
   if (!this.data.connection) this.setData({ connection: api.connection() });
 },
 limitInput(e) { this.setData({ ['limits.' + e.currentTarget.dataset.field]: e.detail.value, editingLimits: true }); },
 configInput(e) { this.setData({ ['connection.' + e.currentTarget.dataset.field]: e.detail.value }); },
 chooseMode(e) {
   const mode = e.currentTarget.dataset.mode;
   const patch = { 'connection.mode': mode };
   if (mode === 'mqtt' && !/^wss?:\/\//.test(this.data.connection.baseUrl || '')) {
     patch['connection.baseUrl'] = 'wss://broker.emqx.io:8084/mqtt';
   }
   this.setData(patch);
 },
 async saveLimits() { if (await this.act('limits', this.data.limits, '阈值已保存')) this.setData({ editingLimits: false }); },
 async saveConnection() {
   if (this._reading) { wx.showToast({title:'正在读取，请稍后再试',icon:'none'}); return; }
   try { api.saveConnection(this.data.connection); this._revision = (this._revision || 0) + 1; this.setData({ state: null, mode: this.data.connection.mode, editingLimits: false, limits: null }); await this.refresh(); if (!this.data.error) wx.showToast({title:'连接配置已保存'}); }
   catch (e) { wx.showModal({title:'请检查连接配置',content:e.message,showCancel:false}); }
 },
 clearHistory() { wx.showModal({title:'清除历史记录？',content:'将删除本机保存的当前模式环境采样与家庭日志，家人资料不受影响。',confirmText:'清除',success:r=>{if(r.confirm){family.clearHistory(this.data.mode);this.redecorate();wx.showToast({title:'已清除'});}}}); },
 simulate(e) { this.act('simulate', { id: e.currentTarget.dataset.id }, '演示状态已切换'); },
 reset() { wx.showModal({title:'重置演示数据？', content:'清除本机演示中的家庭联系方式、消息、阈值和设备状态；不影响真实设备。',success:r=>{if(r.confirm){api.resetDemo();this.setData({editingLimits:false});this.refresh();}}}); }
}));
