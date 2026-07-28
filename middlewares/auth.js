import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'tracking-api-super-secret-key-2026';

/**
 * Middleware para verificar la validez de un JWT en el encabezado Authorization.
 */
export function verifyToken(req, res, next) {
    if (process.env.REQUIRE_AUTH === 'false') {
        return next();
    }

    const authHeader = req.headers['authorization'] || req.headers['Authorization'];

    if (!authHeader) {
        return res.status(401).json({
            success: false,
            message: 'Acceso denegado. Encabezado Authorization (Bearer token) no proporcionado.',
        });
    }

    const parts = authHeader.split(' ');
    if (parts.length !== 2 || parts[0] !== 'Bearer') {
        return res.status(401).json({
            success: false,
            message: 'Formato de token inválido. Formato esperado: "Bearer <token>".',
        });
    }

    const token = parts[1];

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        req.user = decoded;
        return next();
    } catch (error) {
        if (error.name === 'TokenExpiredError') {
            return res.status(401).json({
                success: false,
                message: 'El token de autenticación ha caducado.',
            });
        }
        return res.status(401).json({
            success: false,
            message: 'Token de autenticación inválido.',
        });
    }
}
