import React from 'react';

interface Item {
  id: string;
  label: string;
  done: boolean;
}

type Props = { items: Item[]; loading: boolean };

/** A list of items. */
export function List({ items, loading }: Props) {
  if (loading) return <p>Loading</p>;
  return (
    <ul>
      {items.map((item) => (
        <li key={item.id}>{item.done ? 'x' : ' '} {item.label}</li>
      ))}
    </ul>
  );
}

export default function App() {
  return <List items={[]} loading={false} />;
}
