// Every handler listed for this file in expected.json must be reported; nothing else.
async function save(record) {
  try {
    await db.insert(record);
  } catch (err) {
  }
}

function publish(event) {
  try {
    queue.send(JSON.stringify(event));
  } catch (e) {
  }
}
