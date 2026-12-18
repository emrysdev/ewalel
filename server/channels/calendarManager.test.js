import test from "node:test";
import assert from "node:assert/strict";
import {parseCalendar,renderCalendar,validateCalendarUrl,createChannelManager} from "./calendarManager.js";
const calendar=(events="")=>"BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\n"+events+"END:VCALENDAR\r\n";
const event=(start="20270101",end="20270104",extras="",uid="reservation-1")=>"BEGIN:VEVENT\r\nUID:"+uid+"\r\nDTSTART;VALUE=DATE:"+start+"\r\nDTEND;VALUE=DATE:"+end+"\r\n"+extras+"END:VEVENT\r\n";
test("all-day lodging feed uses checkout as exclusive end",()=>{
  const rows=parseCalendar(calendar(event()));
  assert.equal(rows.length,1);assert.equal(rows[0].start,"2027-01-01");assert.equal(rows[0].end,"2027-01-04");
});
test("folded identifiers and cancelled events",()=>{
  assert.equal(parseCalendar(calendar(event("20270101","20270104","STATUS:CANCELLED\r\n"))).length,0);
  assert.equal(parseCalendar(calendar(event().replace("reservation-1","reser\r\n vation-1")))[0].key,parseCalendar(calendar(event()))[0].key);
});
test("valid empty calendar accepted; HTML and malformed feeds rejected",()=>{
  assert.deepEqual(parseCalendar(calendar()),[]);
  for(const value of ["<html>error</html>", calendar(event()).replace("END:VEVENT",""),calendar(event("20270230")),calendar(event("20270104","20270104")),calendar(event()+event()),calendar(event("20270101","20270104","RRULE:FREQ=DAILY\r\n")),calendar(event().replace("DTSTART;VALUE=DATE:20270101","DTSTART:20270101T100000Z"))]) assert.throws(()=>parseCalendar(value));
});
test("HTTPS provider allowlist rejects lookalike and private URLs",()=>{
  assert.equal(validateCalendarUrl("https://www.airbnb.com/calendar/ical/x.ics","airbnb").hostname,"www.airbnb.com");
  assert.equal(validateCalendarUrl("https://ical.booking.com/v1/export?t=x","booking_com").hostname,"ical.booking.com");
  for(const value of ["http://www.airbnb.com/x","https://airbnb.com.evil.test/x","https://127.0.0.1/x","https://airbnb.com@evil.test/x","https://airbnb.com:444/x","https://ical.booking.com/x"]) assert.throws(()=>validateCalendarUrl(value,"airbnb"));
});
test("export dates round trip with no guest or financial fields and stable UID",()=>{
  const row={kind:"booking",id:"B1",start:"2027-01-01",end:"2027-01-04",name:"Private Guest",email:"private@example.test"};
  const ics=renderCalendar([row]);
  assert.match(ics,/SUMMARY:Unavailable/);
  assert.doesNotMatch(ics,/Private Guest|private@example/);
  assert.equal(parseCalendar(ics)[0].end,"2027-01-04");
  assert.equal(parseCalendar(ics)[0].key,parseCalendar(renderCalendar([row]))[0].key);
});
function manager(){
  const app={get(){},put(){},post(){},delete(){}};
  return createChannelManager({app,pool:{},auth:()=>{},asyncRoute:fn=>fn});
}
test("write guard rejects stale calendars before checking overlaps",async()=>{
  const conn={execute:async()=>[[{id:1}]]};
  await assert.rejects(manager().assertAvailable(conn,"C1","2027-01-01","2027-01-02"),{status:503});
});
test("write guard rejects overlaps and allows free dates (mock SQL)",async()=>{
  const calls=[];
  const conn={execute:async(sql,params)=>{calls.push({sql,params});return [calls.length===1?[]:[{connection_id:1}]];}};
  await assert.rejects(manager().assertAvailable(conn,"C1","2027-01-01","2027-01-02"),{status:409});
  assert.match(calls[1].sql,/e.check_in<\? AND e.check_out>\?/);
  assert.deepEqual(calls[1].params,["C1","2027-01-02","2027-01-01"]);
  await manager().assertAvailable({execute:async()=>[[]]},"C1","2027-01-01","2027-01-02");
});
