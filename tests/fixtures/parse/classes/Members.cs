using System.Collections.Generic;

namespace App.Model
{
    public class Car : Vehicle, IComparable<Car>, App.IO.ISerializable
    {
        public string Name;
        private Engine engine;
        protected List<Wheel> wheels;
        internal int count, total;
        Owner owner;
        protected internal Tag tag;

        public Speed Speed { get; set; }
        private Driver Driver { get { return null; } }
        public int Doors => 4;

        public Car(Engine engine) { this.engine = engine; }

        private Status Start() { return null; }

        public void Stop() { }

        Task<Report> Build() => null;
    }

    public interface IDrivable : IMovable, ISteerable
    {
        Gear Gear { get; }
    }

    public struct Point : IShape
    {
        public int X;
    }

    public record Person(string Name) : Entity;
}
