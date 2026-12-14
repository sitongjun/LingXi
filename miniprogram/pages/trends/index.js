const { page } = require('../../services/page');

const PERIOD_TEXT = { 6: '近 6 小时', 24: '近 24 小时', 168: '近 7 天' };
const COLORS = { temperature: ['#F2735A', 'rgba(242,115,90,0.28)', 'rgba(242,115,90,0)'], humidity: ['#6E86E8', 'rgba(110,134,232,0.26)', 'rgba(110,134,232,0)'] };

Page(page({
  data: { metric: 'temperature', period: 24, periodText: PERIOD_TEXT[24], unit: '°C', points: [], summary: null },
  afterRefresh() { this.compute(); },
  onReady() { this._ready = true; if (this.data.state) this.compute(); },
  chooseMetric(e) { const m = e.currentTarget.dataset.metric; this.setData({ metric: m, unit: m === 'temperature' ? '°C' : '%' }); this.compute(); },
  choosePeriod(e) { const p = Number(e.currentTarget.dataset.period); this.setData({ period: p, periodText: PERIOD_TEXT[p] }); this.compute(); },
  compute() {
    if (!this.data.state) return;
    const metric = this.data.metric;
    const points = this.data.state.history.filter(p => p.at >= Date.now() - this.data.period * 3600000 && Number.isFinite(p[metric]));
    const values = points.map(p => p[metric]);
    const summary = values.length ? { min: Math.min(...values).toFixed(1), max: Math.max(...values).toFixed(1), avg: (values.reduce((a, b) => a + b, 0) / values.length).toFixed(1), count: values.length } : null;
    this.setData({ points, summary }, () => { if (this._ready) this.draw(); });
  },
  draw() {
    const points = this.data.points, metric = this.data.metric, period = this.data.period;
    const query = wx.createSelectorQuery().in(this);
    query.select('#trend').boundingClientRect(rect => {
      if (!rect) return;
      const ctx = wx.createCanvasContext('trend', this), w = rect.width, h = rect.height;
      ctx.clearRect(0, 0, w, h);
      if (!points.length) { ctx.draw(); return; }
      const values = points.map(p => p[metric]);
      const limit = this.data.state.limits[metric];
      const lo = Math.floor(Math.min(...values, limit) - 2), hi = Math.ceil(Math.max(...values, limit) + 2);
      const left = 34, right = w - 12, top = 16, bottom = h - 26;
      const y = v => bottom - (v - lo) / (hi - lo) * (bottom - top);
      const start = points[0].at, end = points[points.length - 1].at;
      const x = p => points.length === 1 ? (left + right) / 2 : left + (p.at - start) / Math.max(1, end - start) * (right - left);
      const c = COLORS[metric];
      ctx.setFontSize(10); ctx.setTextAlign('right');
      for (let i = 0; i < 4; i++) {
        const value = lo + (hi - lo) * i / 3, yy = y(value);
        ctx.setStrokeStyle('#F5E6DC'); ctx.setLineWidth(1); ctx.beginPath(); ctx.moveTo(left, yy); ctx.lineTo(right, yy); ctx.stroke();
        ctx.setFillStyle('#B49C90'); ctx.fillText(value.toFixed(0), left - 6, yy + 3);
      }
      // 面积渐变
      if (points.length > 1) {
        const g = ctx.createLinearGradient(0, top, 0, bottom);
        g.addColorStop(0, c[1]); g.addColorStop(1, c[2]);
        ctx.beginPath(); ctx.moveTo(x(points[0]), bottom);
        points.forEach(p => ctx.lineTo(x(p), y(p[metric])));
        ctx.lineTo(x(points[points.length - 1]), bottom); ctx.closePath();
        ctx.setFillStyle(g); ctx.fill();
      }
      ctx.setLineDash([5, 5]); ctx.setStrokeStyle('#E7A35E'); ctx.setLineWidth(1.5);
      ctx.beginPath(); ctx.moveTo(left, y(limit)); ctx.lineTo(right, y(limit)); ctx.stroke(); ctx.setLineDash([]);
      ctx.setStrokeStyle(c[0]); ctx.setLineWidth(2.6); ctx.setLineCap && ctx.setLineCap('round'); ctx.setLineJoin && ctx.setLineJoin('round');
      ctx.beginPath(); points.forEach((p, i) => { if (i === 0) ctx.moveTo(x(p), y(p[metric])); else ctx.lineTo(x(p), y(p[metric])); }); ctx.stroke();
      // 最新一点高亮
      const lastP = points[points.length - 1];
      ctx.setFillStyle('#ffffff'); ctx.beginPath(); ctx.arc(x(lastP), y(lastP[metric]), 6, 0, 2 * Math.PI); ctx.fill();
      ctx.setFillStyle(c[0]); ctx.beginPath(); ctx.arc(x(lastP), y(lastP[metric]), 4, 0, 2 * Math.PI); ctx.fill();
      const label = p => { const d = new Date(p.at); return period > 24 ? (d.getMonth() + 1) + '/' + d.getDate() : d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'); };
      ctx.setFillStyle('#B49C90'); ctx.setTextAlign('left'); ctx.fillText(label(points[0]), left, h - 5);
      ctx.setTextAlign('right'); ctx.fillText(label(lastP), right, h - 5); ctx.draw();
    }).exec();
  }
}));
