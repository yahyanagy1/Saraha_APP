import nodemailer from "nodemailer"

export const sendEmail=async({to,subject,html})=>{
    const transporter=nodemailer.createTransport({
        host:"smtp.ethereal.email",
        port:587,
        auth:{
            user:process.env.USER,
            pass:process.env.PASSWORD
        },
        tls:{
            rejectUnauthorized:false
        }
    })

    const info = await transporter.sendMail({
        from:"saraha app <saraha@gmail.com>",
        to,
        subject,
        html
    })

    console.log(info.accepted)
}