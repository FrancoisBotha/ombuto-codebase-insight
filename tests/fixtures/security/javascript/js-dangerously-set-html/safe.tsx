// Safe counterpart for js-dangerously-set-html.
export function Post({ body }: { body: string }) {
  return (
    <article>
      <div dangerouslySetInnerHTML={{ __html: '<br/>' }} />
      <div>{body}</div>
    </article>
  );
}
