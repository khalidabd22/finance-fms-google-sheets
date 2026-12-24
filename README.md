# Accounts & Finance Tracking System (Google Sheets + Apps Script)

A web app for small businesses that tracks money coming in from customers and money going out to vendors. The data stays in a Google Sheet. Staff work in a web app with their own login.

> **This is a demo project. All companies, people and amounts are fictional.**

![Dashboard](dashboard.png)

## The problem

Small businesses often track invoices and vendor bills by hand. Follow-ups are forgotten, payments come late, and nobody can say where a bill is stuck.

## The solution

Every invoice and every bill moves through fixed steps. Each step has a planned date, an actual date and a delay, so late work is visible at once.

**Money coming in:** Send invoice > Customer confirms > Follow-up > Payment received

**Money going out:** Verify bill > Approve > Second approval for big bills > Plan > Release payment > Vendor confirms

## Features

- Dashboard with amounts to collect and to pay, age of balances, and a 6-month trend
- Daily follow-up list with promised dates and broken promises
- Payment reminders: automatic by email, or one click to open a ready WhatsApp message
- Part payments, tax deducted (TDS), disputes, write-offs and reversals
- Duplicate bill check, so the same vendor bill is not entered twice
- Two-person rule: the same person cannot enter, verify, approve and pay one bill. An admin can, but it is logged
- Separate permissions for every user
- Document upload (PDF, JPG, PNG), ageing report, cash plan, team report, CSV download
- Works on computer and phone

## Screenshots

**Follow-ups: who to call today**
![Follow-ups](follow-ups.png)

**Vendor bill with its steps**
![Vendor bill](vendor-bill.png)

**Cash plan: expected money in and out**
![Cash plan](cash-plan.png)

**Users and permissions**
![Users and permissions](users.png)

**Phone view**

<img src="phone.png" width="320" alt="Follow-ups on a phone">

## Security

- Login and permission are checked on the server for every request
- Passwords are stored as salted hashes, not in the sheet
- 5 wrong passwords lock the account for 15 minutes
- Text typed into forms cannot run as a formula or as HTML
- An activity log records logins, approvals, payments and changes

Do not share the Google Sheet with staff. Give them only the web app link.

## How to install

1. Create a new Google Sheet and open **Extensions > Apps Script**.
2. Paste `Code.gs` into the `Code.gs` file.
3. Add an HTML file named `Index` and paste `Index.html` into it. Save.
4. Reload the sheet. Run **FMS > 1. Setup**, allow access, then run Setup once more.
5. Optional: run **FMS > Load demo data** for 50 invoices and 50 bills.
6. In Apps Script choose **Deploy > New deployment > Web app**. Execute as: **Me**. Who has access: **Anyone**.
7. Open the link. The first login is `admin` / `1234`. **Change this password at once**, and clear the demo data before real use.

## Tools

Google Sheets, Google Apps Script, HTML, CSS, JavaScript. No paid service is needed.

## Not included

- It records payments. It does not move money or connect to a bank
- It is not accounting or tax software
- WhatsApp messages are not sent automatically
- It is made for small teams and a few thousand records, not for very large data
