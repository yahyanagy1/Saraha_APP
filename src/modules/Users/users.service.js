// src/modules/Users/users.service.js
import { userModel } from "../../DB/models/users.model.js";
import { errorRes } from "../../utils/error.handle.js";
import jwt from "jsonwebtoken"
import { createHash,compareHash } from "../../utils/security/hash.js";
import { decodeToken, tokenEnum } from "../../middlewares/auth.middleware.js";
import { OAuth2Client } from "google-auth-library";
import { ProviderEnum } from "./users.types.js";
import { sendEmail } from "../../utils/email/sendEmail.js";
import {emailTemplate} from "../../utils/email/emailTemplate.js"
import { random } from "../../utils/email/createOtp.js";
import { redisClient } from "../../DB/redis.connect.js";
import { attemptsBlockCountKey, attemptsBlockKey, attemptsKey, confirmEmailKey, resendOtpKey, userPrefixKey, userSessionJwtIdKey, userSessionJwtIdPrefixKey } from "../../utils/redis.services.js";
const googleClient = new OAuth2Client()

const calcBlockSecs =(count)=>
{
    const Block_Mins_Array = [5,15,60,300,1440]
    const index = Math.min(count,Block_Mins_Array.length)
    return Block_Mins_Array[index-1] * 60
}

const createLoginTokens = async(user)=>
{
    const jwtid = random()
    const accessToken = jwt.sign({
        _id:user._id,
        email:user.email
    },process.env.ACCESS_TOKEN_SECRET,{expiresIn:"30M",jwtid})

    const refreshToken = jwt.sign({
        _id:user._id,
        email:user.email
    },process.env.REFRESH_TOKEN_SECRET,{expiresIn:"7d",jwtid})

    await redisClient.set(userSessionJwtIdKey(user._id,jwtid),jwtid,{
        expiration:{
            type:"EX",
            value:7*24*60*60
        }
    })
    return {accessToken,refreshToken}
}

export const signupService = async({fullname,email,password,gender,phone,bio,age,userName})=>
{
    const [isEmailExist,isUserNameExist] = await Promise.all([
        userModel.findOne({email}),
        userModel.findOne({userName})
    ])
    if(isEmailExist || isUserNameExist){
        errorRes({msg:`${isEmailExist?"email":"username"}  already exists`,
            statusCode:400})
    }

    const user = await userModel.create({
        fullname,
        email,
        password:await createHash(password),
        gender,
        phone,
        bio,
        age,
        userName
    })

    const otp=random(6)
    await redisClient.set(confirmEmailKey(user._id),await createHash(otp),{
        expiration:{
            type:"EX",
            value: 5 * 60
        }
    })
    await redisClient.set(resendOtpKey(user._id),0,{
        expiration:{
            type:"EX",
            value:60
        }
    })
    await redisClient.incr(attemptsKey(user._id))

    try{
        await sendEmail({
            to:email,
            subject:"confirm email",
            html:emailTemplate({otp,subject:"confirm email"})
        })
    }
    catch(error){
        console.log("send email failed =>",error.message)
    }

    return {data:user}
}

export const loginService = async({identifier,password})=>
{
    const user = await userModel.findOne({$or:[
        {email:identifier},
        {userName:identifier}]})
    if(!user){
        errorRes({msg:"invalid credentials",
            statusCode:400})
    }
    const isMatch = await compareHash(password, user.password);
    if (!isMatch) {
        errorRes({ msg: "invalid credentials", statusCode: 400 });
    }
    const tokens = await createLoginTokens(user)
    return {data:tokens}
}

export const refreshToken=async({authorization})=>
{
    const {user,jti} = await decodeToken({authorization,tokenType:tokenEnum.refresh})
    const accessToken = jwt.sign({_id:user._id},process.env.ACCESS_TOKEN_SECRET,{expiresIn:"30M",jwtid:jti})
    return {data:{accessToken}}
}

export const googleLogin =async(token)=>
{
    const ticket = await googleClient.verifyIdToken({
        idToken:token,
        audience:process.env.CLIENT_ID
    })

    const {email,name,picture,email_verified} = ticket.getPayload()
    if(!email_verified){
        errorRes({msg:"email not verified",statusCode:400})
    }

    let user = await userModel.findOne({email})
    if(user && user.provider!==ProviderEnum.google)
    {
        errorRes({msg:"use your provider",statusCode:400})
    }

    if(!user){
        const [firstname,...rest] = (name || "user").split(" ")
        user = await userModel.create({
            email,
            firstname,
            lastname:rest.join(" ") || "-",
            userName:`${email.split("@")[0]}_${random()}`,
            profileImage:picture,
            provider:ProviderEnum.google,
            confirmedAt:new Date()
        })
    }

    const tokens = await createLoginTokens(user)
    return {data:tokens}
}

export const confirmEmail = async (email, otp) => {
    if (!email || !otp) {
        errorRes({
            msg: "email and otp are required",
            statusCode: 400
        })
    }
    const user = await userModel.findOne({
        email,
        confirmedAt: {
            $exists: false
        }
    })

    if (!user) {
        errorRes({
            msg: "user not found or already confirmed",
            statusCode: 404,
        })
    }

    const isBlocked = await redisClient.get(attemptsBlockKey(user._id))

    if (isBlocked) {
        const blockedTTL = await redisClient.ttl(attemptsBlockKey(user._id))
        errorRes({
            msg: `try again after ${Math.ceil(blockedTTL / 60)} M`,
            statusCode: 400
        })
    }

    const hashedOtp = await redisClient.get(confirmEmailKey(user._id))

    if (!hashedOtp) {
        errorRes({
            msg: "invalid or expired otp",
            statusCode: 400
        })
    }

    const isOtpCorrect = await compareHash(otp, hashedOtp)

    if (!isOtpCorrect) {
        const attempts = await redisClient.incr(attemptsKey(user._id))
        if (attempts >= 5) {
            const blockCount = await redisClient.incr(attemptsBlockCountKey(user._id))
            const blockSecs = calcBlockSecs(blockCount)
            await redisClient.set(attemptsBlockKey(user._id), 0, {
                expiration: {
                    type: "EX",
                    value: blockSecs
                }
            })
            await redisClient.del(attemptsKey(user._id))
            errorRes({
                msg: `try again after ${Math.ceil(blockSecs / 60)} M`,
                statusCode: 400
            })
        }
        errorRes({
            msg: "invalid otp",
            statusCode: 400
        })
    }

    user.confirmedAt = new Date()
    await user.save()

    const userkeys = await redisClient.keys(`${userPrefixKey(user._id)}*`)
    if (userkeys.length) {
        await redisClient.del(userkeys)
    }

    return {
        data: {}
    }
}

export const resendConfirmEmailOtp=async(email)=>
{
    const user = await userModel.findOne({email,
        confirmedAt:{
            $exists:false
        }})
    if(!user)
    {
        errorRes({
            msg:"user not found",
            statusCode:404
        })
    }

    const userId = user._id
    const isBlocked = await redisClient.get(attemptsBlockKey(userId))
    if (isBlocked) {
        const blockedTTL = await redisClient.ttl(attemptsBlockKey(userId))
        errorRes({
            msg: `try again after ${Math.ceil(blockedTTL / 60)} M`,
            statusCode: 400
        })
    }

    const cannotResend = await redisClient.get(resendOtpKey(userId))
    if (cannotResend) {
        const resendTTL = await redisClient.ttl(resendOtpKey(userId))
        errorRes({
            msg: `wait ${resendTTL > 0 ? resendTTL : 60} seconds before requesting a new otp`,
            statusCode: 400
        })
    }

    const attempts = await redisClient.incr(attemptsKey(userId))
    if (attempts >= 5) {
        const blockCount = await redisClient.incr(attemptsBlockCountKey(userId))
        const blockSecs = calcBlockSecs(blockCount)
        await redisClient.set(attemptsBlockKey(userId), 0, {
            expiration: {
                type: "EX",
                value: blockSecs
            }
        })
        await redisClient.del(attemptsKey(userId))
        errorRes({
            msg: `try again after ${Math.ceil(blockSecs / 60)} M`,
            statusCode: 400
        })
    }

    await redisClient.set(resendOtpKey(userId), 0, {
        expiration: {
            type: "EX",
            value: 60
        }
    })

    const otp=random(6)
    await redisClient.set(confirmEmailKey(userId),await createHash(otp),{
        expiration:{
            type:"EX",
            value: 5 * 60
        }
    })

    try{
        await sendEmail({
            to:email,
            subject:"confirm email",
            html:emailTemplate({otp,subject:"confirm email"})
        })
    }
    catch(error){
        console.log("send email failed =>",error.message)
    }

    return {data:{}}
}

export const forgetPassSendOtp = async (email) => {
    if (!email) {
        errorRes({
            msg: "email is required",
            statusCode: 400
        })
    }
    const user = await userModel.findOne({ email })

    if (!user) {
        return
    }

    if (user.otp?.expireIn > Date.now()) {
        return
    }

    const otp = random(6)

    user.otp = {
        code:await createHash(otp),
        expireIn: new Date(Date.now() + 5 * 60 * 1000)
    }
    await user.save()

    await sendEmail({
        to: email,
        subject: "forget password",
        html: emailTemplate({
            otp,
            subject: "forget password"
        })
    })

    return {
        data: {}
    }
}

export const resetPassword=async(email,otp,password)=>
{
    const user = await userModel.findOne({email})
    if(!user)
    {
        errorRes({
            msg:"user not found",
            statusCode:404
        })
    }
    await checkOtp(user,otp)
    user.password = await createHash(password)
    user.otp = undefined
    await user.save()
    return {
        data:{}
    }
}

export const checkOtp=async(user,otp)=>
{
    if (!user.otp || user.otp.expireIn < Date.now()) {
        errorRes({
            msg: "otp expired",
            statusCode: 404
        })
    }
    const isMatch = await compareHash(String(otp), user.otp.code).catch(() => false)
    if (!isMatch) {
        errorRes({
            msg: "in-valid otp",
            statusCode: 400
        })
    }
}

export const logout = async(userId,jti)=>
{
    const deletecount = await redisClient.del(userSessionJwtIdKey(userId,jti))
    if(deletecount<1)
    {
        errorRes({
            msg:"already logged out",
            statusCode:400
        })
    }
    return {
        data:{}
    }
}

export const logoutFromAllDevices = async(userId)=>
{
    const sessionKeys = await redisClient.keys(`${userSessionJwtIdPrefixKey(userId)}:*`)
    if(!sessionKeys.length)
    {
        errorRes({
            msg:"already logged out",
            statusCode:400
        })
    }
    await redisClient.del(sessionKeys)
    return {
        data:{}
    }
}