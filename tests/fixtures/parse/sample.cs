using System;

namespace Demo
{
    /// <summary>A counter.</summary>
    public class Counter : IShape
    {
        private int count = 0;

        public int Count { get; set; }

        /// <summary>Adds n.</summary>
        public int Add(int n, int m)
        {
            if (n > 0 && m > 0 || n < -5)
            {
                for (int i = 0; i < n; i++)
                {
                    count += i;
                }
            }
            else if (n == 0)
            {
                count = 0;
            }
            else
            {
                count--;
            }
            return count;
        }

        static string Kind(int n) => n switch
        {
            1 => "one",
            2 or 3 => "few",
            _ when n > 10 => "many",
            _ => "some",
        };

        void Loop(int[] xs)
        {
            foreach (var x in xs)
            {
                var y = x;
                while (y > 0)
                {
                    y--;
                    if (y == 2) goto done;
                }
            }
            try
            {
                Loop(xs);
            }
            catch (InvalidOperationException e) when (count > 0)
            {
                count = -1;
            }
            catch
            {
                count = 3;
            }
            Func<int, int> f = a => a > 0 ? a : -a;
            var z = xs?.Length ?? 0;
            done:
            return;
        }

        public Counter() { }

        public double Area() => 0;
    }

    public interface IShape
    {
        double Area();
    }

    public struct Point { public int X; }

    enum Mode { A, B }

    public record Rec(int X);
}
