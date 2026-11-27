// performance/query-in-loop, positive (XLAP-011): Sequelize and TypeORM.
import { Order } from './models/order';
import { userRepository } from './repositories';

export async function orderTotals(ids: string[]): Promise<number[]> {
  const out: number[] = [];
  for (const id of ids) {
    const order = await Order.findByPk(id); // FIRES
    const owner = await userRepository.findOneBy({ id: order!.ownerId }); // FIRES
    out.push(order!.total + (owner ? 0 : 1));
  }
  return out;
}
