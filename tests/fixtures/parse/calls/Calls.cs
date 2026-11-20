using System;
using System.Threading.Tasks;

namespace App
{
    public class Service : BaseService
    {
        private readonly IRepo _repo;
        private readonly Cache _cache = new Cache();

        public Service(IRepo repo) : base(repo)
        {
            _repo = repo;
        }

        public async Task<Item> Load(string id)
        {
            var item = await _repo.FindAsync(id);
            this._repo.Save(item);
            Validate(item);
            var h = Helper.Hash(id);
            System.Console.WriteLine(item);
            var m = new Models.Model<string>();
            return new Item(item);
        }

        public string Name => Format(_repo.Name());

        private void Validate(Item item)
        {
            Console.WriteLine(item);
        }

        public static int Factorial(int n)
        {
            return n <= 1 ? 1 : n * Factorial(n - 1);
        }

        public void Each(List<Item> items)
        {
            items.ForEach(i => Process(i));
            int Local() => Compute();
            Local();
        }
    }
}
