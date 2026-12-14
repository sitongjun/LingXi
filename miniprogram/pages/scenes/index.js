const { page } = require('../../services/page');
Page(page({
 data: { scenes: [
  { id: 'home', emoji: '🏡', en: 'WELCOME HOME', title: '温暖回家', desc: '打开客厅灯与卧室灯，迎接你回家。', action: '客厅灯 开启 · 卧室灯 开启' },
  { id: 'sleep', emoji: '🌙', en: 'GOOD NIGHT', title: '安心入睡', desc: '关闭两盏灯，温湿度监测与自动报警继续守护。', action: '客厅灯 关闭 · 卧室灯 关闭' },
  { id: 'away', emoji: '🌿', en: 'SEE YOU SOON', title: '离家节能', desc: '一键关闭灯光，不改变报警阈值和报警状态。', action: '客厅灯 关闭 · 卧室灯 关闭' }
 ] },
 run(e) { const id = e.currentTarget.dataset.id; wx.showModal({ title: '执行这个场景？', content: '将同时调整客厅与卧室灯光。', success: r => { if (r.confirm) this.act('scene', { id }, this.data.mode === 'demo' ? '演示场景已执行' : '场景已确认'); } }); }
}));
