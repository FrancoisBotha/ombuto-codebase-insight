// performance/query-in-loop, regression (XLAP-011): false positives found
// while building the rule. None of these may give a finding.
import _ from 'lodash';
import { User, Message } from '../models';

export async function regressions(req, res) {
  // The query is the loop's collection, not inside its body: it runs once.
  for (const u of await User.findAll({ where: { active: true } })) {
    u.seen = true;
  }
  (await Message.findOne({ _id: req.params.id })).parts.forEach((p) => p.trim());
  // A lodash helper with an ORM-like name is not a query.
  for (const list of req.body.lists) {
    _.findLastIndex(list, (x) => x.done);
  }
  // A long $in list still batches.
  for (const page of pages(req.body.ids)) {
    await Message.updateMany(
      { _id: { $in: page.ids }, conversationId: req.params.conversationId, user: req.user.id, isCreatedByUser: false },
      { $set: { read: true, readAt: new Date(), readBy: req.user.id, readFrom: req.headers['user-agent'] ?? 'unknown' } },
    );
  }
  // The query runs after the loop, not in it.
  const ids = [];
  for (const m of req.body.messages) ids.push(m.id);
  res.json(await Message.find({ _id: { $in: ids } }));
}
