import React from 'react';

type Props = { title: string };

export class Header extends React.Component<Props, State> implements Focusable {
  private ref: HTMLElement | null = null;
  state: State = { open: false };

  render(): JSX.Element {
    return <h1>{this.props.title}</h1>;
  }
}
