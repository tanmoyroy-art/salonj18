const AWS = require('aws-sdk');

/**
 * S3 Service - Handles file uploads to AWS S3
 */
class S3Service {
  constructor() {
    // Initialize S3 client with credentials from environment
    this.s3 = new AWS.S3({
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      region: process.env.AWS_REGION || 'us-east-1'
    });
    
    this.bucketName = process.env.AWS_S3_BUCKET;
  }

  /**
   * Upload PDF to S3
   * @param {Buffer} fileBuffer - PDF file buffer
   * @param {string} fileName - File name with extension
   * @returns {Promise<string>} - S3 public URL
   */
  async uploadPDF(fileBuffer, fileName) {
    try {
      if (!this.bucketName) {
        console.warn('⚠️ [S3] Bucket name not configured, skipping upload');
        return null;
      }

      if (!this.s3.config.credentials?.accessKeyId) {
        console.warn('⚠️ [S3] AWS credentials not configured, skipping upload');
        console.log('   Credentials check:', {
          hasAccessKey: !!process.env.AWS_ACCESS_KEY_ID,
          hasSecretKey: !!process.env.AWS_SECRET_ACCESS_KEY,
          configAccessKey: !!this.s3.config.credentials?.accessKeyId
        });
        return null;
      }

      // Generate unique key
      const timestamp = Date.now();
      const key = `invoices/${timestamp}_${fileName}`;

      console.log(`📤 [S3] Uploading ${fileName} to S3...`);
      console.log(`    Key: ${key}`);
      console.log(`    Bucket: ${this.bucketName}`);
      console.log(`    Region: ${this.s3.config.region}`);
      console.log(`    Buffer size: ${fileBuffer.length} bytes`);

      const params = {
        Bucket: this.bucketName,
        Key: key,
        Body: fileBuffer,
        ContentType: 'application/pdf'
        // No ACL - rely on bucket policy for public access
      };

      const result = await this.s3.upload(params).promise();
      
      // Generate presigned URL without expiration (permanent)
      const presignedUrl = this.s3.getSignedUrl('getObject', {
        Bucket: this.bucketName,
        Key: key
        // No Expires - URL will not expire
      });
      
      console.log(`✅ [S3] File uploaded successfully`);
      console.log(`    URL: ${presignedUrl}`);
      return presignedUrl; // Returns the permanent presigned URL
    } catch (err) {
      console.error('❌ [S3] Upload error:', err.message);
      console.error('    Code:', err.code);
      console.error('    Details:', err);
      return null; // Return null on error, don't fail the whole operation
    }
  }

  /**
   * Delete PDF from S3
   */
  async deletePDF(key) {
    try {
      if (!this.bucketName) return false;

      const params = {
        Bucket: this.bucketName,
        Key: key
      };

      await this.s3.deleteObject(params).promise();
      console.log(`✅ [S3] File deleted: ${key}`);
      return true;
    } catch (err) {
      console.error('❌ [S3] Delete error:', err.message);
      return false;
    }
  }
}

module.exports = new S3Service();
