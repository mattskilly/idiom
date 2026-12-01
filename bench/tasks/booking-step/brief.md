# Booking: pick a time

Build one step of an appointment booking flow for a physiotherapy clinic. Call it "the clinic"; it has no brand name. Build it at `/`.

The person has already chosen a 45-minute assessment with any available therapist. This step picks a date and time. It must hold:

- A step indicator (service, time, details, confirm) showing this is step 2 of 4.
- A summary of the chosen service with its duration and price ($85) and a way to go back and change it.
- A week view of dates with previous / next week controls; days with no availability are visibly unavailable.
- For the selected date, the available time slots grouped into morning, afternoon and evening. One day must show a "no times left" state with a suggestion of the next available day.
- A selected slot that is unmistakable, and a continue button that is disabled until a slot is chosen.
- The clinic's time zone, stated.

Use simulated availability in the browser. Choose your own colours, type and spacing.
