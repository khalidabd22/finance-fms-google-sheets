# Accounts Receivable and Payable Management System

A role-based web application, built on Google Sheets and Apps Script, that gives small and mid-sized businesses clear control over customer collections and vendor payments.

> **Portfolio demonstration.** All companies, people and figures shown are fictional.

![Dashboard](dashboard.png)

## Business Challenge

Many businesses manage invoices and vendor bills across separate spreadsheets and messages. Follow-ups are missed, payments arrive late, and it is difficult to establish where a bill is held up or who is responsible for it.

## Solution

Every invoice and vendor bill follows a defined workflow. Each stage has a planned date, an actual date and an automatically calculated delay.

**Receivables:** Send Invoice → Customer Confirmation → Collection

**Payables:** Verification → Approval → Final Approval (high-value bills) → Payment Planning → Payment Release → Vendor Confirmation

## Key Features

**Receivables**
- Daily follow-up list with promised dates and missed commitments
- Automated email reminders, and prepared WhatsApp messages that a user reviews and sends
- Partial receipts, tax deducted at source (TDS), disputes, write-offs and reversals
- Statement of account for each customer with a running balance, ready to print, save as PDF or export as CSV
- Customer credit terms, with a warning when a credit limit is exceeded

**Payables**
- Verification checklist and a second approval for high-value bills
- Duplicate bill detection for each vendor
- Vendor bank account verification before a bank transfer can be recorded
- Segregation of duties: one person cannot enter, verify, approve and pay the same bill. An administrator can override this, and the override is logged

**Management insight**
- Dashboard with outstanding balances, ageing and a six-month trend
- Collection Health score, average collection period and overdue exposure
- Key Insights: findings generated automatically from live data, each linked to the relevant page
- Payment rating (A to D) for every customer, based on the average number of days late
- Cash plan showing expected inflow and outflow
- Ageing report, team report and CSV export

**Administration**
- Individual access permissions for every user
- Configurable stage lead times, weekly days off and holidays
- Document storage with version history (PDF, JPG, PNG)

The interface is responsive, works on desktop and mobile, and offers light and dark modes.

## Screenshots

**Daily follow-up list**
![Follow-ups](follow-ups.png)

**Vendor bill with complete stage history**
![Vendor bill](vendor-bill.png)

**Customer statement of account**
![Statement of account](statement.png)

**Customers with payment ratings**
![Customers](customers.png)

**Dark mode**
![Dark mode](dark-mode.png)

**Cash plan**
![Cash plan](cash-plan.png)

**User access permissions**
![Users and permissions](users.png)

**Mobile view**

<img src="phone.png" width="320" alt="Follow-up list on a mobile phone">

## Security

- Authentication and authorisation are enforced on the server for every request
- Passwords are stored as salted PBKDF2 hashes, separately from the spreadsheet
- Accounts are locked for 15 minutes after five unsuccessful sign-in attempts
- Collection staff see only their own customers by default
- User input is protected against formula and HTML injection
- Key actions are recorded in an activity log

Staff should be given access to the web application only. The underlying spreadsheet should remain private to its owner.

## Technology

Google Sheets · Google Apps Script · JavaScript · HTML · CSS

The system runs within a Google account and does not require a separate server.

## Installation

1. Create a new Google Sheet and open **Extensions → Apps Script**.
2. Replace the contents of `Code.gs` with the `Code.gs` file from this repository.
3. Add an HTML file named `Index`, paste in the contents of `Index.html`, and save.
4. Reload the spreadsheet and run **FMS → 1. Setup**. Grant the requested permissions, then run Setup again.
5. Optionally, run **FMS → Load demo data** to add 50 sample invoices and 50 vendor bills.
6. In Apps Script, select **Deploy → New deployment → Web app**. Set *Execute as* to **Me** and *Who has access* to **Anyone**.
7. Open the web app and sign in with `admin` / `1234`. **Change this password immediately**, and clear the demo data before live use.

## Scope and Limitations

- The system records payments. It does not transfer funds or connect to a bank.
- It is not a replacement for accounting or tax software.
- WhatsApp messages are not sent automatically.
- It is designed for small teams and several thousand records. Larger operations should use a dedicated database.
