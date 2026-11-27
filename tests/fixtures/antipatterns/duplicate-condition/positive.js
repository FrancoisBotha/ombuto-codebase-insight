// logic/duplicate-condition: positive. Each chain repeats a condition that
// calls nothing, so the later branch can never run.

export function sameName(a, b) {
  if (a) {
    return 1;
  } else if (b) {
    return 2;
  } else if (a) {
    return 3;
  }
  return 0;
}

export function comparison(status) {
  if (status === 'open') return 1;
  else if (status === "closed") return 2;
  else if (status === "open") return 3; // quotes are unified
  return 0;
}

export function whitespaceAndComments(user) {
  if (user.role == 'admin' && user.active) return 1;
  else if ((user.role  ==  'admin' /* again */ && user.active)) return 2;
  return 0;
}

export function adjacent(n) {
  if (n > 10) return 'big';
  else if (n > 10) return 'huge';
  else return 'small';
}
