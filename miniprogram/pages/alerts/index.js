const { page } = require('../../services/page');
Page(page({ data: { filter: 'all' },
 filter(e) { this.setData({ filter: e.currentTarget.dataset.filter }); },
 ack(e) { this.act('ack', { id: e.currentTarget.dataset.id }, '已标记为已读'); }
}));
