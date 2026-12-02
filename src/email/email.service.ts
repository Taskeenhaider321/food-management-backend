import { Injectable } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import * as ejs from 'ejs';
import * as path from 'path';
import * as fs from 'fs';
import { buildFrontendUrl } from '../config/frontend-url';

@Injectable()
export class EmailService {
  private transporter: nodemailer.Transporter;

  constructor() {
    this.transporter = nodemailer.createTransport({
      host: process.env.EMAIL_HOST,
      port: parseInt(process.env.EMAIL_PORT || '587'),
      secure: false,
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
    });
  }

  private renderTemplate(templateName: string, data: any): string {
    const templatePath = path.join(__dirname, `templates/${templateName}.ejs`);
    const template = fs.readFileSync(templatePath, 'utf-8');
    return ejs.render(template, data);
  }

  async sendRegistrationEmail(
    email: string,
    name: string,
    username: string,
    password: string,
  ): Promise<void> {
    // Credentials must still reach the user, so a misconfigured FRONTEND_URL
    // drops the sign-in button instead of linking to a wrong/localhost URL.
    let signInUrl: string | null = null;
    try {
      signInUrl = buildFrontendUrl('signin', { username });
    } catch (error: any) {
      console.error(
        `Registration email sent without sign-in link: ${error?.message}`,
      );
    }

    const html = this.renderTemplate('registrationConfirmation', {
      name,
      username,
      password,
      signInUrl,
    });

    const mailOptions = {
      from: process.env.EMAIL_USER,
      to: email,
      subject: 'Welcome to FSQ360 - Your Account is Ready!',
      html,
    };

    await this.transporter.sendMail(mailOptions);
    console.log(`Registration email sent to ${email}`);
  }

  /**
   * Company Admin invitation: contains a single-use password setup link —
   * never a plain-text password.
   */
  async sendCompanyAdminInviteEmail(params: {
    email: string;
    name: string;
    userName: string;
    companyName?: string;
    setupUrl: string;
    signInUrl: string;
    websiteUrl: string;
    expiresInHours: number;
  }): Promise<void> {
    const html = this.renderTemplate('companyAdminInvite', {
      ...params,
      companyName: params.companyName || '',
    });

    await this.transporter.sendMail({
      from: process.env.EMAIL_USER,
      to: params.email,
      subject: 'FSQ360 - Set up your Company Admin account',
      html,
    });
    console.log(`Company admin invite email sent to ${params.email}`);
  }

  async sendTrainerRegistrationEmail(
    email: string,
    name: string,
    username: string,
    password: string,
  ): Promise<void> {
    return this.sendRegistrationEmail(email, name, username, password);
  }

  async sendNotificationEmail(
    email: string,
    userName: string,
    message: string,
    actionUrl?: string,
  ): Promise<void> {
    const html = this.renderTemplate('notificationEmail', {
      userName,
      message,
      actionUrl,
    });

    const mailOptions = {
      from: process.env.EMAIL_USER,
      to: email,
      subject: 'FSQ360 Notification',
      html,
    };

    await this.transporter.sendMail(mailOptions);
    console.log(`Notification email sent to ${email}`);
  }

  async sendMRMEmail(
    email: string,
    meetingDate: string,
    meetingTime: string,
    location: string,
    agenda: string,
  ): Promise<void> {
    const html = this.renderTemplate('mrmEmailTemplate', {
      meetingDate,
      meetingTime,
      location,
      agenda,
    });

    const mailOptions = {
      from: process.env.EMAIL_USER,
      to: email,
      subject: 'Management Review Meeting - FSQ360',
      html,
    };

    await this.transporter.sendMail(mailOptions);
    console.log(`MRM email sent to ${email}`);
  }

  async sendEmail(to: string, subject: string, text: string): Promise<void> {
    const mailOptions = {
      from: process.env.EMAIL_USER,
      to,
      subject,
      text,
    };

    await this.transporter.sendMail(mailOptions);
    console.log(`Email sent to ${to}`);
  }
}
