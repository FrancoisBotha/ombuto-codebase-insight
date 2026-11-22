// Fixture for js-dangerously-set-html. Never executed.
export function Post({ body }: { body: string }) {
  return <div dangerouslySetInnerHTML={{ __html: body }} />; // expect-match
}

export function Preview({ md }: { md: string }) {
  return (
    <section
      dangerouslySetInnerHTML={{ __html: `<h1>${md}</h1>` }} // expect-match
    />
  );
}
