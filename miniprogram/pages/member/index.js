const family = require('../../services/family');

const SUGGEST = { '长辈本人': '👵', '老伴': '👴', '儿子': '👨', '女儿': '👩', '儿媳': '👩', '女婿': '👨', '孙辈': '👧', '邻居': '👨', '护工': '🧑‍⚕️', '其他': '🐱' };

Page({
  data: { form: null, isNew: true, large: false, avatars: family.AVATARS, colors: family.COLORS, relations: family.RELATIONS },
  onLoad(options = {}) {
    const f = family.load();
    const found = options.id && f.members.find(m => m.id === options.id);
    const used = f.members.map(m => m.color);
    this.setData({
      large: f.largeText,
      isNew: !found,
      form: found ? Object.assign({}, found) : {
        name: '', relation: f.members.length ? '' : '长辈本人', phone: '', note: '', emergency: false,
        avatar: family.AVATARS[f.members.length % family.AVATARS.length],
        color: family.COLORS.find(c => !used.includes(c)) || family.COLORS[0]
      }
    });
  },
  input(e) { this.setData({ ['form.' + e.currentTarget.dataset.field]: e.detail.value }); },
  pickAvatar(e) { this._avatarPicked = true; this.setData({ 'form.avatar': e.currentTarget.dataset.value }); },
  pickColor(e) { this.setData({ 'form.color': e.currentTarget.dataset.value }); },
  pickRelation(e) {
    const rel = e.currentTarget.dataset.value;
    const patch = { 'form.relation': rel };
    if (this.data.isNew && !this._avatarPicked) patch['form.avatar'] = SUGGEST[rel];   // 没手动选过头像时，按关系推荐一个
    this.setData(patch);
  },
  emergency(e) { this.setData({ 'form.emergency': !!e.detail.value }); },
  save() {
    try {
      family.saveMember(this.data.form);
      wx.showToast({ title: this.data.isNew ? '欢迎加入这个家' : '已保存', icon: 'success' });
      setTimeout(() => wx.navigateBack(), 500);
    } catch (e) { wx.showModal({ title: '还差一点', content: e.message, showCancel: false }); }
  },
  remove() {
    wx.showModal({ title: '移除 ' + this.data.form.name + '？', content: '只删除本机保存的资料，不影响其他家人。', confirmText: '移除', success: r => {
      if (!r.confirm) return;
      family.removeMember(this.data.form.id);
      wx.navigateBack();
    } });
  }
});
