// performance/query-in-loop, positive (XLAP-011). Every line marked FIRES
// must give exactly one finding; nothing else may.
import { User, Message } from '../models';
import prisma from '../lib/prisma';

export async function listConversations(req, res) {
  const conversations = await loadConversations(req.user.id);
  for (const convo of conversations) {
    convo.lastMessage = await Message.findOne({ conversationId: convo.id }).lean(); // FIRES
  }
  const owners = await Promise.all(conversations.map((c) => User.findById(c.userId))); // FIRES
  conversations.forEach(async (c) => {
    c.count = await prisma.message.count({ where: { conversationId: c.id } }); // FIRES
  });
  for (const id of Object.keys(req.body.flags)) {
    await Message.updateOne({ _id: id }, { flagged: true }); // FIRES
  }
  res.json({ conversations, owners });
}
