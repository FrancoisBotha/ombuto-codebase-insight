// performance/query-in-loop, negative (XLAP-011): resolved ORM queries that
// must stay silent. Literal and range loops, loops that are not over a
// collection, and loops that already batch ($in, IN lists, include).
import { User, Message } from '../models';
import { Op } from 'sequelize';
import prisma from '../lib/prisma';

export async function handler(req, res) {
  const user = await User.findById(req.params.id);
  for (const role of ['admin', 'owner']) {
    await User.findOne({ role });
  }
  for (let i = 0; i < 3; i++) {
    await Message.findOne({ seq: i });
  }
  Array.from({ length: 5 }).forEach(async (_, i) => {
    await Message.findOne({ seq: i });
  });
  let cursor = req.query.cursor;
  while (cursor) {
    cursor = (await Message.findOne({ after: cursor }))?.next;
  }
  for (const chunk of chunks(req.body.ids)) {
    await Message.updateOne({ _id: { $in: chunk } }, { read: true });
  }
  for (const chunk of chunks(req.body.ids)) {
    await prisma.message.findMany({ where: { id: { in: chunk } } });
  }
  for (const chunk of chunks(req.body.ids)) {
    await User.findAll({ where: { id: { [Op.in]: chunk } } });
  }
  for (const c of await prisma.conversation.findMany({ include: { messages: true } })) {
    await prisma.message.count({ where: { conversationId: c.id } });
  }
  res.json(user);
}
