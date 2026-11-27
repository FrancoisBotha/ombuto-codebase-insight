// performance/query-in-loop, ambiguous (XLAP-011): each loop probably runs a
// query per item, but the rule can't prove it, so it reports nothing.
import { getRepository } from 'typeorm';
import { User } from '../models';

export class UserService {
  constructor(userModel) {
    this.userModel = userModel;
  }

  async owners(items) {
    // Receiver is an injected model: not resolved from an import.
    for (const it of items) {
      await this.userModel.findOne({ id: it.ownerId });
    }
    // A local repository: the callee is known by name only.
    const repo = getRepository(User);
    for (const it of items) {
      await repo.findOneBy({ id: it.ownerId });
    }
    // The callback is not inline: the loop body is unknown.
    items.forEach(loadOwner);
    // The model name is shadowed by a parameter.
    items.map((User) => User.findOne({ id: 1 }));
  }
}

async function loadOwner(it) {
  return User.findOne({ id: it.ownerId });
}
