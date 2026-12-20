"use strict";

const MONTHS = Object.freeze(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]);

/**
 * Day and time as the Node-RED log writes them, such as "20 Dec 14:32:05".
 * A status stays until the next message, so the time alone would not say
 * which day it was, and the same text finds the matching lines in the log.
 */
function logTime(date) {
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${time}`;
}

module.exports = {
  logTime,
};
