// src/modules/Users/users.controller.js
import { Router } from "express";
import { signupService, loginService, refreshToken, confirmEmail, forgetPassSendOtp, resendConfirmEmailOtp, logout, logoutFromAllDevices } from "./users.service.js";
import { successRes } from "../../utils/success.res.js";
import { errorRes } from "../../utils/error.handle.js";
import { auth, authorization } from "../../middlewares/auth.middleware.js";
import { resetPasswordSchema, signupSchema } from "./user.validation.js";
import { validation } from "../../middlewares/validation.middleware.js";
import { RoleEnum } from "./users.types.js";
import { googleLogin } from "./users.service.js";
import { resetPassword } from "./users.service.js";
import { uploadFile } from "../../utils/multer.js";
const userRouter = Router()

export const routes = {
    base: "/users",
    signup: "/signup", //POST
    login: "/login", //POST
    me: "/me", //GET
    refreshToken: "/refresh-Token", //POST
    googleSignup: "/signup/gmail", //POST
    confirmEmail: "/confirm-email", //PATCH
    forgetPass: "/forget-password", //PATCH
    resetPassword:"/reset-password", //PATCH
    uploadFile:"/upload-file", //POST
    resendConfirmEmailOtp:"/resend-confirm-email-otp", //POST
    logoutFromAllDevices:"/logout-from-all-devices", //POST
    logoutFromOneDevice:"/logout-from-one-device" //POST
}

userRouter.post(routes.signup,validation(signupSchema),async(req,res)=>
{
    const {data} = await signupService(req.body)
    return successRes({res,status:201},data)
})

userRouter.post(routes.login,async(req,res)=>
{
    const {identifier,password} = req.body
    const {data} = await loginService({identifier,password})
    return successRes({res,status:200},data)
})

userRouter.get(routes.me,auth,authorization(RoleEnum.user),async(req,res)=>
{
    const user = req.user
    successRes({res,status:200},{data:user})
})

userRouter.post(routes.refreshToken,async(req,res)=>
{
    const authorization=req.headers.authorization
    const {data}=await refreshToken({authorization})
    return successRes({res},data)
})

userRouter.post(routes.googleSignup,async(req,res)=>{
    const {data}=await googleLogin(req.body.idToken)
    successRes({res},data)
})

userRouter.patch(routes.confirmEmail, async (req, res) => {
    const { email, otp } = req.body
    const { data } = await confirmEmail(email, otp)
    return successRes({res},data)
})

userRouter.patch(routes.forgetPass, async (req, res) => {
    const { email } = req.body
    await forgetPassSendOtp(email)
    return successRes({res,msg:"otp send to email if exist"})
})

userRouter.patch(routes.resetPassword,validation(resetPasswordSchema),async(req,res)=>{
    const {email,otp,password} = req.body
    await resetPassword(email,otp,password)
    successRes({res})
})

userRouter.post(routes.uploadFile,auth,uploadFile("users").fields([
    {name:"image",maxCount:1},
    {name:"images",maxCount:8}
]),async(req,res)=>{
    const image = req.files?.image?.[0]
    if(!image){
        errorRes({msg:"image is required",statusCode:400})
    }
    req.user.profileImage = image.path
    await req.user.save()
    successRes({res})
})

userRouter.post(routes.resendConfirmEmailOtp,async(req,res)=>{
    const {email}=req.body
    const {data}= await resendConfirmEmailOtp(email)
    successRes({res},data)
})

userRouter.post(routes.logoutFromAllDevices,auth,async(req,res)=>{
    await logoutFromAllDevices(req.user._id)
    successRes({res})
})

userRouter.post(routes.logoutFromOneDevice,auth,async(req,res)=>{
    await logout(req.user._id,req.jti)
    successRes({res})
})

export default userRouter