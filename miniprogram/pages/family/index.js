const family = require('../../services/family');
const { page } = require('../../services/page');

/* 成员围绕小房子排成一圈（百分比坐标） */
function orbitOf(members) {
  const n = members.length;
  return members.slice(0, 8).map((m, i) => {
    const a = (-90 + i * 360 / Math.min(n, 8)) * Math.PI / 180;
    return Object.assign({}, m, { x: Math.round(50 + 38 * Math.cos(a)), y: Math.round(48 + 38 * Math.sin(a)), delay: (i * 0.45).toFixed(2) });
  });
}

Page(page({
  data: { form: null, editing: false, orbit: [] },
  afterRefresh() {
    const f = family.load();
    const patch = { orbit: orbitOf(f.members) };
    if (!this.data.editing) patch.form = { homeName: f.homeName, motto: f.motto, largeText: f.largeText };
    this.setData(patch);
  },
  input(e) { this.setData({ ['form.' + e.currentTarget.dataset.field]: e.detail.value, editing: true }); },
  large(e) { this.setData({ 'form.largeText': e.detail.value, editing: true }); },
  save() {
    try {
      family.saveInfo(this.data.form);
      this.setData({ editing: false });
      this.redecorate();
      wx.showToast({ title: '家庭信息已保存', icon: 'success' });
    } catch (e) { wx.showModal({ title: '还差一点', content: e.message, showCancel: false }); }
  },
  addMember() { wx.navigateTo({ url: '/pages/member/index' }); },
  editMember(e) { wx.navigateTo({ url: '/pages/member/index?id=' + e.currentTarget.dataset.id }); }
}));
